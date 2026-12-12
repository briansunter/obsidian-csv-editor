import { expect, it, vi } from "vitest";
import { promptSettingsSwitch, SettingsSwitchModal } from "../../src/SettingsSwitchModal";

it("closing the prompt without a choice cancels", async () => {
	await expect(promptSettingsSwitch({} as never, "a.csv")).resolves.toBe("cancel");
});

it.each(["save", "discard", "cancel"] as const)("resolves with the picked choice (%s)", (choice) => {
	const resolve = vi.fn();
	const modal = new SettingsSwitchModal({} as never, "a.csv", resolve);
	(modal as unknown as { pick: (c: string) => void }).pick(choice);
	expect(resolve).toHaveBeenCalledWith(choice);
});
