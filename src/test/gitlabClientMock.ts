import { vi } from "vitest";

const state = vi.hoisted(() => ({ current: undefined as object | undefined }));

vi.mock("../features/gitlab/client", () => ({
  gitlabClient: new Proxy(
    {},
    {
      get(_target, key) {
        if (!state.current)
          throw new Error("Create a FakeGitLabClient before rendering");
        const value = Reflect.get(state.current, key);
        return typeof value === "function" ? value.bind(state.current) : value;
      },
    },
  ),
}));

export function useFakeGitLabClient(client: object) {
  state.current = client;
}
