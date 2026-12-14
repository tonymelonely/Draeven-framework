/* Draeven Core: moderation and message helpers */

import { expect, test, vi } from "vitest";
import { createActions } from "./actions.js";

test("message helpers work without a guild", async () => {
  const client = {
    pinMessage: vi.fn().mockResolvedValue(undefined),
    reactToMessage: vi.fn().mockResolvedValue(undefined),
    editChannelMessage: vi.fn().mockResolvedValue(undefined),
    deleteChannelMessage: vi.fn().mockResolvedValue(undefined),
  };

  const actions = createActions(undefined, client);
  expect(actions).toBeDefined();

  await actions!.pin("10", "20");
  await actions!.react({ id: "10" }, "20", "👍");
  await actions!.editMessage("10", "20", "hi");
  await actions!.deleteMessage("10", "20", "gone");

  expect(client.pinMessage).toHaveBeenCalledWith("10", "20");
  expect(client.reactToMessage).toHaveBeenCalledWith("10", "20", "👍");
  expect(client.editChannelMessage).toHaveBeenCalledWith("10", "20", { content: "hi" });
  expect(client.deleteChannelMessage).toHaveBeenCalledWith("10", "20", "gone");
});

test("guild helpers require a guild id", async () => {
  const actions = createActions(undefined, {
    kickMember: vi.fn(),
  });

  await expect(actions!.kick("1")).rejects.toThrow("A guild is required");
});

test("kick uses the guild and user id", async () => {
  const kickMember = vi.fn().mockResolvedValue(undefined);
  const actions = createActions("99", { kickMember });

  await actions!.kick({ id: "5" }, "bye");
  expect(kickMember).toHaveBeenCalledWith("99", "5", "bye");
});

test("roles, unban, and channels use the guild connection", async () => {
  const addMemberRole = vi.fn().mockResolvedValue(undefined);
  const removeMemberRole = vi.fn().mockResolvedValue(undefined);
  const unbanMember = vi.fn().mockResolvedValue(undefined);
  const createGuildChannel = vi.fn().mockResolvedValue({ id: "7", name: "tickets" });
  const editChannelOverwrite = vi.fn().mockResolvedValue(undefined);
  const deleteChannel = vi.fn().mockResolvedValue(undefined);
  const actions = createActions("99", {
    addMemberRole,
    removeMemberRole,
    unbanMember,
    createGuildChannel,
    editChannelOverwrite,
    deleteChannel,
  });

  await actions!.addRole("5", "3", "join");
  await actions!.removeRole({ id: "5" }, "3");
  await actions!.unban("5", "appeal");
  await expect(actions!.createChannel({ name: "tickets", kind: "category" })).resolves.toEqual({
    id: "7",
    name: "tickets",
  });
  await actions!.setOverwrite("8", { id: "99", type: 0, deny: "2048" }, "lock");
  await actions!.deleteChannel("8", "closed");

  expect(addMemberRole).toHaveBeenCalledWith("99", "5", "3", "join");
  expect(removeMemberRole).toHaveBeenCalledWith("99", "5", "3", undefined);
  expect(unbanMember).toHaveBeenCalledWith("99", "5", "appeal");
  expect(createGuildChannel).toHaveBeenCalledWith("99", { name: "tickets", kind: "category" });
  expect(editChannelOverwrite).toHaveBeenCalledWith("8", { id: "99", type: 0, deny: "2048" }, "lock");
  expect(deleteChannel).toHaveBeenCalledWith("8", "closed");
});
