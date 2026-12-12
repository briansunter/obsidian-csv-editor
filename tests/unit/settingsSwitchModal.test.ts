import { expect, it, vi } from "vitest";
import { promptSettingsSwitch, SettingsSwitchModal } from "../../src/SettingsSwitchModal";
import { Setting } from "../mocks/obsidian";

it("closing the prompt without a choice cancels", async () => {
	await expect(promptSettingsSwitch({} as never, "a.csv")).resolves.toBe("cancel");
});

it.each(["save", "discard", "cancel"] as const)("resolves with the picked choice (%s)", (choice) => {
	const resolve = vi.fn();
	const modal = new SettingsSwitchModal({} as never, "a.csv", resolve);
	(modal as unknown as { pick: (c: string) => void }).pick(choice);
	expect(resolve).toHaveBeenCalledWith(choice);
});

it.each([
	["Save and switch", "save"],
	["Discard and switch", "discard"],
	["Cancel", "cancel"],
] as const)("the %s button resolves %s", (label, choice) => {
	Setting.buttons.length = 0;
	const resolve = vi.fn();
	const modal = new SettingsSwitchModal({} as never, "a.csv", resolve);
	modal.onOpen();
	expect(Setting.buttons.map((b) => b.text)).toEqual(["Cancel", "Discard and switch", "Save and switch"]);
	Setting.buttons.find((b) => b.text === label)!.click();
	expect(resolve).toHaveBeenCalledWith(choice);
});
