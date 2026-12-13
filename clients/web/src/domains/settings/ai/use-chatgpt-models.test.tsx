import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { client } from "@/generated/daemon/client.gen";
import type * as CapabilityHooks from "@/hooks/use-assistant-capability";
import type * as OrgHooks from "@/hooks/use-is-org-ready";

mock.module(
  "@/hooks/use-is-org-ready",
  (): Partial<typeof OrgHooks> => ({ useIsOrgReady: () => true }),
);
mock.module(
  "@/hooks/use-assistant-capability",
  (): Partial<typeof CapabilityHooks> => ({
    assistantCapabilityOptions: (capability, assistantId) =>
      queryOptions({
        queryKey: ["assistant-capability", capability, assistantId],
        queryFn: async () => true,
        retry: false,
      }),
  }),
);

const { useChatgptModels } = await import("./use-chatgpt-models");
const post = spyOn(client, "post");
let queryClient: QueryClient;

function response(data: unknown) {
  return {
    data,
    request: new Request("https://example.com/discover-chatgpt"),
    response: Response.json(data),
  };
}
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  post.mockReset();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

test("a malformed discovery response is a recoverable load error, not a model list", async () => {
  for (const malformed of [
    null,
    { models: [{ provider: "chatgpt", id: 5 }], fetchedAt: "2026-12-13" },
    { models: "gpt-new", fetchedAt: "2026-12-13" },
    { models: [] },
  ]) {
    queryClient.clear();
    post.mockResolvedValue(response(malformed));
    const { result, unmount } = renderHook(
      () => useChatgptModels("assistant-1", true),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe(
      "Could not list ChatGPT models. Check your subscription sign-in, then try again.",
    );
    expect(result.current.models).toEqual([]);
    unmount();
  }
});

test("a valid response after a malformed one lists the models", async () => {
  post.mockResolvedValue(response({ models: [{ id: 7 }] }));
  const { result } = renderHook(() => useChatgptModels("assistant-1", true), {
    wrapper: Wrapper,
  });
  await waitFor(() => expect(result.current.status).toBe("error"));
  post.mockResolvedValue(
    response({
      models: [{ provider: "chatgpt", id: "gpt-new", displayName: "GPT New" }],
      fetchedAt: "2026-12-13T00:00:00.000Z",
    }),
  );
  await act(() => result.current.refresh());
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.models).toEqual([
    { provider: "chatgpt", id: "gpt-new", displayName: "GPT New" },
  ]);
  expect(result.current.fetchedAt).toBe("2026-12-13T00:00:00.000Z");
});
