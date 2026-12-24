import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  mock,
  test,
} from "bun:test";

const sdk = await import("@/generated/daemon/sdk.gen");

type Reply = { data?: Record<string, unknown>; response?: Response };

let restartReply: Reply;
let health: () => Reply;

const ok = (data: Record<string, unknown>): Reply => ({
  data,
  response: new Response(null, { status: 200 }),
});
const status = (code: number): Reply => ({
  response: new Response(null, { status: code }),
});

mock.module("@/generated/daemon/sdk.gen", () => ({
  ...sdk,
  lifecycleRestartPost: async () => restartReply,
  healthzGet: async () => health(),
}));

const { restartRemoteAssistant } =
  await import("@/domains/settings/restart-remote-assistant");

/** Runs a restart to its end, skipping the time it spends waiting. */
async function run() {
  let begun = false;
  let outcome: string | undefined;
  const done = restartRemoteAssistant("a-1", () => {
    begun = true;
  }).then((result) => {
    outcome = result;
  });
  for (let i = 0; i < 1_000 && outcome === undefined; i++) {
    for (let tick = 0; tick < 10; tick++) {
      await Promise.resolve();
    }
    jest.advanceTimersByTime(1_000);
  }
  await done;
  return { begun, outcome };
}

beforeEach(() => {
  jest.useFakeTimers();
  restartReply = ok({ startedAt: "old" });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("restartRemoteAssistant", () => {
  test("waits for a new healthy process, not the one being replaced", async () => {
    const replies: (() => Reply)[] = [
      () => ok({ status: "healthy", startedAt: "old" }),
      () => status(502),
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => ok({ status: "MIGRATING", startedAt: "new" }),
      () => ok({ status: "healthy", startedAt: "new" }),
    ];
    let polls = 0;
    health = () => replies[polls++]();

    expect(await run()).toEqual({ begun: true, outcome: "back" });
    expect(polls).toBe(replies.length);
  });

  test("gives up when only the old process ever answers", async () => {
    health = () => ok({ status: "healthy", startedAt: "old" });
    expect(await run()).toEqual({ begun: true, outcome: "not-back" });
  });

  test.each([
    ["no answer", {}, "unreachable"],
    ["a gateway that lost the assistant", status(502), "unreachable"],
    ["an assistant without the route", status(404), "too-old"],
    ["an error from the assistant", status(500), "refused"],
  ] as const)("never says it began after %s", async (_name, reply, outcome) => {
    restartReply = reply;
    expect(await run()).toEqual({ begun: false, outcome });
  });
});
