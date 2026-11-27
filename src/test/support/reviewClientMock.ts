import { vi } from "vitest";

const state = vi.hoisted(() => ({ current: undefined as object | undefined }));

vi.mock("../../features/review/client", () => ({
  reviewClient: new Proxy(
    {},
    {
      get(_target, key) {
        if (!state.current)
          throw new Error("Create a FakeReviewClient before rendering");
        const value = Reflect.get(state.current, key);
        return typeof value === "function" ? value.bind(state.current) : value;
      },
    },
  ),
}));

export function useFakeReviewClient(client: object) {
  state.current = client;
}
