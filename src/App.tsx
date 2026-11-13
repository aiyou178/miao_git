import { PlatformProvider } from "./platform/MiaoGitPlatform";
import { tauriPlatform } from "./platform/tauriPlatform";
import { MiaoGitShell } from "./components/MiaoGitShell";
export function App() {
  return (
    <PlatformProvider platform={tauriPlatform}>
      <MiaoGitShell />
    </PlatformProvider>
  );
}
