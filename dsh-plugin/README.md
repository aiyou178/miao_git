# @aiyou178/dsh-miaogit

Host-only DSH (Cordis) bundle for MiaoGit on macOS and Linux, tested with
DSH 0.3.0-rc.2. From the DSH profile directory, install the npm archive and
add the package name to the profile's `dsh.profile.bundles` list. For example,
the plugin-specific portion of the profile manifest is:

```json
{
  "dependencies": { "@aiyou178/dsh-miaogit": "0.1.0" },
  "dsh": { "profile": { "bundles": ["@aiyou178/dsh-miaogit"] } }
}
```

Keep the existing base bundles. The plugin provides
`miaogitDesktop`; a desktop shell injects it and calls `createHandoff(changed)`.
Connect only while the native companion is installed, enabled and verified.
A connection to a running app returns its current origins and an opaque generation.
For a plain user click, call `open(generation, href)` only for an exact origin in
that snapshot. A false reply permits ordinary browser navigation; a rejected
promise means delivery is unknown and must not be replayed. Call `close()` on
revocation, unload or user change. The protocol has no file, shell or evaluation API.

The npm package does not run installers. The shell owns signed native distribution,
the launch gesture and its navigation surfaces. Miaoness uses a fixed copy of this
module and its own plugin catalog. The independent MiaoGit window retains the
application identity, credentials, website tabs and native review workspace.
