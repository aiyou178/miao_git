// Produce a publishable, platform-independent DSH bundle and an optional native
// companion. Neither npm publish nor any release upload runs from this script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  createReadStream,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const SUPPORTED_TARGETS = ["linux-arm64", "linux-x64", "macos-arm64", "macos-x64"];
const TARGET_PATTERN = /^(macos|linux)-(arm64|x64)$/;
const DSH_TAG_PATTERN =
  /^dsh-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?)$/;

const MACHO_MAGIC_64_LE = 0xfeedfacf;
const MACHO_FAT_MAGIC_BE = 0xcafebabe;
const MACHO_FAT_MAGIC_64_BE = 0xcafebabf;
const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;
const ELF_MACHINE_X86_64 = 62;
const ELF_MACHINE_AARCH64 = 183;

function readCargoVersion(tomlPath) {
  const lines = readFileSync(tomlPath, "utf8").split(/\r?\n/);
  let inPackage = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      inPackage = line === "[package]";
      continue;
    }
    if (!inPackage) continue;
    const match = line.match(/^version\s*=\s*"([^"]+)"/);
    if (match) return match[1];
  }
  throw new Error(`Could not find [package] version in ${tomlPath}`);
}

function verifyRepoMetadata() {
  const plugin = JSON.parse(readFileSync("dsh-plugin/package.json", "utf8"));
  const rootVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
  const tauriVersion = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
  const cargoVersion = readCargoVersion("src-tauri/Cargo.toml");
  if (
    rootVersion !== plugin.version ||
    rootVersion !== tauriVersion ||
    rootVersion !== cargoVersion
  ) {
    throw new Error(
      `MiaoGit versions differ (package.json=${rootVersion}, dsh-plugin=${plugin.version}, tauri.conf=${tauriVersion}, Cargo.toml=${cargoVersion})`,
    );
  }
  if (!readFileSync("LICENSE").equals(readFileSync("dsh-plugin/LICENSE"))) {
    throw new Error("dsh-plugin/LICENSE differs from root LICENSE");
  }
  return { plugin, version: rootVersion };
}

function parseReleaseTag(tag, expectedVersion) {
  const match = DSH_TAG_PATTERN.exec(tag);
  if (!match) {
    throw new Error(`Invalid DSH release tag "${tag}"; expected dsh-vX.Y.Z`);
  }
  const tagVersion = match[1];
  if (tagVersion !== expectedVersion) {
    throw new Error(
      `DSH release tag "${tag}" does not match package version "${expectedVersion}"`,
    );
  }
  return { tag, version: tagVersion, prerelease: tagVersion.includes("-") };
}

function verifyNativeBinary(binaryPath, target) {
  const fd = openSync(binaryPath, "r");
  try {
    const header = Buffer.alloc(4096);
    const read = readSync(fd, header, 0, header.length, 0);
    if (read < 20) {
      throw new Error(`Native binary ${binaryPath} is too small (${read} bytes)`);
    }
    if (target.startsWith("macos-")) {
      const expectedCpu = target === "macos-arm64" ? CPU_TYPE_ARM64 : CPU_TYPE_X86_64;
      const magicLE = header.readUInt32LE(0);
      if (magicLE === MACHO_MAGIC_64_LE) {
        const cpuType = header.readUInt32LE(4);
        if (cpuType !== expectedCpu) {
          throw new Error(
            `Mach-O architecture mismatch for ${target}: got 0x${cpuType.toString(16)}`,
          );
        }
        return;
      }
      const magicBE = header.readUInt32BE(0);
      if (magicBE === MACHO_FAT_MAGIC_BE || magicBE === MACHO_FAT_MAGIC_64_BE) {
        const stride = magicBE === MACHO_FAT_MAGIC_64_BE ? 32 : 20;
        const count = header.readUInt32BE(4);
        const limit = Math.min(count, Math.floor((read - 8) / stride));
        for (let i = 0; i < limit; i++) {
          if (header.readUInt32BE(8 + i * stride) === expectedCpu) return;
        }
        throw new Error(`Universal Mach-O binary does not contain ${target} slice`);
      }
      throw new Error(`Binary ${binaryPath} is not a 64-bit Mach-O executable for ${target}`);
    }
    const isElf =
      header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
    if (!isElf || header[4] !== 2 || header[5] !== 1) {
      throw new Error(`Binary ${binaryPath} is not a 64-bit little-endian ELF for ${target}`);
    }
    const expectedMachine = target === "linux-arm64" ? ELF_MACHINE_AARCH64 : ELF_MACHINE_X86_64;
    const machine = header.readUInt16LE(18);
    if (machine !== expectedMachine) {
      throw new Error(`ELF machine mismatch for ${target}: got ${machine}`);
    }
  } finally {
    closeSync(fd);
  }
}

function stageFile(source, dest, executable) {
  const stat = lstatSync(source);
  if (!stat.isFile()) {
    throw new Error(`Expected regular file: ${source}`);
  }
  if (!executable || (stat.mode & 0o777) === 0o755) {
    try {
      linkSync(source, dest);
      return;
    } catch {
      // Fall back to copy across filesystems or restricted directories.
    }
  }
  copyFileSync(source, dest);
  if (executable) chmodSync(dest, 0o755);
}

function sha256File(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function packNpmBundle(out, plugin) {
  const npmExec = process.env.npm_execpath;
  const args = ["pack", "./dsh-plugin", "--pack-destination", out, "--ignore-scripts", "--json"];
  const raw = npmExec
    ? execFileSync(process.execPath, [npmExec, ...args], { encoding: "utf8" })
    : execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { encoding: "utf8" });
  const [bundle] = JSON.parse(raw);
  const expected = [...plugin.files, "package.json"].sort();
  if (JSON.stringify(expected) !== JSON.stringify(bundle.files.map(f => f.path).sort())) {
    throw new Error("Unexpected DSH package contents");
  }
  console.log(bundle.filename, bundle.integrity);
  return bundle;
}

async function finalizeReleaseDir(dir, version, tagInfo) {
  const resolvedDir = resolve(dir);
  const npmName = `aiyou178-dsh-miaogit-${version}.tgz`;
  const targetEntries = SUPPORTED_TARGETS.map(target => ({
    target,
    filename: `miaogit-dsh-${version}-${target}.tar.gz`,
  }));
  const allFiles = [npmName, ...targetEntries.map(entry => entry.filename)];
  for (const filename of allFiles) {
    const full = join(resolvedDir, filename);
    if (!lstatSync(full).isFile()) {
      throw new Error(`Missing release artifact: ${full}`);
    }
  }
  const hashes = await Promise.all(allFiles.map(filename => sha256File(join(resolvedDir, filename))));
  const byName = new Map(allFiles.map((filename, index) => [filename, hashes[index]]));
  const checksumLines = allFiles
    .slice()
    .sort()
    .map(filename => `${byName.get(filename)}  ${filename}\n`)
    .join("");
  writeFileSync(join(resolvedDir, "SHA256SUMS.txt"), checksumLines, "utf8");
  const targets = Object.fromEntries(
    targetEntries.map(entry => [entry.target, byName.get(entry.filename)]),
  );
  const manifest = {
    version,
    tag: tagInfo?.tag ?? `dsh-v${version}`,
    npm: {
      filename: npmName,
      sha256: byName.get(npmName),
    },
    targets,
  };
  const manifestName = `miaogit-dsh-${version}-assets.json`;
  writeFileSync(join(resolvedDir, manifestName), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(manifest));
}

const { values } = parseArgs({
  options: {
    native: { type: "string" },
    target: { type: "string" },
    out: { type: "string" },
    tag: { type: "string" },
    "check-tag": { type: "string" },
    "native-only": { type: "boolean", default: false },
    finalize: { type: "string" },
  },
});

const { plugin, version } = verifyRepoMetadata();

if (values["check-tag"]) {
  console.log(JSON.stringify(parseReleaseTag(values["check-tag"], version)));
  process.exit(0);
}

const tagInfo = values.tag ? parseReleaseTag(values.tag, version) : undefined;

if (values.finalize) {
  await finalizeReleaseDir(values.finalize, version, tagInfo);
  process.exit(0);
}

if (values["native-only"] && (!values.native || !values.target)) {
  throw new Error("--native-only requires both --native and --target");
}

const out = resolve(values.out ?? "artifacts/dsh");
mkdirSync(out, { recursive: true });

if (!values["native-only"]) {
  packNpmBundle(out, plugin);
}

if (values.native || values.target) {
  const target = values.target;
  if (!values.native || !target || !TARGET_PATTERN.test(target) || !lstatSync(values.native).isFile()) {
    throw new Error("Provide a regular release binary and a macos/linux arm64/x64 target");
  }
  verifyNativeBinary(values.native, target);
  const work = mkdtempSync(join(tmpdir(), "miaogit-bridge-"));
  try {
    const inputs = {
      miaogit: values.native,
      LICENSE: "LICENSE",
      "NOTICE.md": "NOTICE.md",
      "package.json": "dsh-plugin/package.json",
      "index.mjs": "dsh-plugin/index.mjs",
      "links.mjs": "dsh-plugin/links.mjs",
      "icon.png": "dsh-plugin/icon.png",
      ...(target.startsWith("macos-") ? { "icon.icns": "src-tauri/icons/icon.icns" } : {}),
    };
    for (const [name, source] of Object.entries(inputs)) {
      stageFile(source, join(work, name), name === "miaogit");
    }
    const name = "miaogit-dsh-" + version + "-" + target + ".tar.gz";
    const file = join(out, name);
    execFileSync("tar", ["-czf", file, "-C", work, ...Object.keys(inputs)], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    console.log(name, await sha256File(file));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
