import { describe, expect, it } from "vitest";
import {
	bindingForEvent,
	KEY_BINDINGS,
} from "../packages/client/src/keymap.js";

type Binding = {
	code: string;
	role: string;
	action: string;
};

const bindings = KEY_BINDINGS as readonly Binding[];

function eventFor(code: string, key = code): KeyboardEvent {
	return {
		code,
		key,
		repeat: false,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		target: null,
	} as unknown as KeyboardEvent;
}

// Every key from the table in docs/seats-and-joining.md and the named action
// it registers for the chunk that builds it.
const TABLE_ACTIONS: ReadonlyArray<readonly [string, readonly string[]]> = [
	["Space", ["raise-hand"]],
	["Enter", ["open-chat"]],
	["Digit1", ["accept-request-1", "gather-players"]],
	["Digit2", ["accept-request-2", "select-edition"]],
	["Digit3", ["accept-request-3", "read-rules"]],
	["Backspace", ["leave-chat"]],
	["KeyT", ["show-square"]],
	["KeyN", ["toggle-phase", "show-night-info"]],
	["KeyC", ["characters"]],
	["KeyO", ["night-order"]],
	["KeyU", ["users"]],
	["KeyQ", ["settings"]],
	["Slash", ["shortcuts"]],
	["KeyZ", ["timer"]],
	["KeyR", ["recall"]],
	["KeyG", ["reveal-grimoire"]],
	["KeyW", ["victory"]],
	["KeyV", ["nominations"]],
	["KeyD", ["deafen"]],
	["Period", ["mute"]],
	["Comma", ["camera"]],
	["KeyL", ["leave"]],
	["F11", ["fullscreen"]],
	["Digit4", ["regular-or-house-rule"]],
	["Digit5", ["select-characters"]],
	["Tab", ["focus-text"]],
	["Escape", ["close-popup"]],
];

describe("M1a.7 shared keymap registry", () => {
	it("registers every key in the table as a named action", () => {
		for (const [code, actions] of TABLE_ACTIONS) {
			for (const action of actions) {
				expect(
					bindings.some(
						(binding) => binding.code === code && binding.action === action,
					),
					`${code} -> ${action}`,
				).toBe(true);
			}
		}
	});

	it("registers Q (settings) and storyteller 4 (Regular or House Rule) as named actions", () => {
		expect(
			bindings.some(
				(binding) => binding.code === "KeyQ" && binding.action === "settings",
			),
		).toBe(true);
		expect(
			bindings.some(
				(binding) =>
					binding.code === "Digit4" &&
					binding.role === "storyteller" &&
					binding.action === "regular-or-house-rule",
			),
		).toBe(true);
	});

	it("resolves named actions for each role and ignores storyteller keys for players", () => {
		expect(bindingForEvent(eventFor("KeyQ"), "player")?.action).toBe(
			"settings",
		);
		expect(bindingForEvent(eventFor("KeyQ"), "storyteller")?.action).toBe(
			"settings",
		);
		expect(bindingForEvent(eventFor("Digit4"), "storyteller")?.action).toBe(
			"regular-or-house-rule",
		);
		expect(bindingForEvent(eventFor("Digit4"), "player")).toBeNull();
		expect(bindingForEvent(eventFor("KeyN"), "storyteller")?.action).toBe(
			"toggle-phase",
		);
		expect(bindingForEvent(eventFor("KeyN"), "player")?.action).toBe(
			"show-night-info",
		);
		expect(bindingForEvent(eventFor("KeyN"), "spectator")).toBeNull();
		for (const code of ["KeyZ", "KeyR", "KeyG", "KeyW"]) {
			expect(bindingForEvent(eventFor(code), "player"), code).toBeNull();
		}
		for (const [code, action] of [
			["Escape", "close-popup"],
			["Tab", "focus-text"],
			["Period", "mute"],
			["KeyD", "deafen"],
			["KeyL", "leave"],
			["F11", "fullscreen"],
			["Slash", "shortcuts"],
		] as const) {
			expect(bindingForEvent(eventFor(code), "player")?.action, code).toBe(
				action,
			);
			expect(
				bindingForEvent(eventFor(code), "spectator")?.action,
				code,
			).toBe(action);
		}
	});

	it("ignores modifier combinations", () => {
		const event = {
			...eventFor("KeyD"),
			ctrlKey: true,
		} as unknown as KeyboardEvent;
		expect(bindingForEvent(event, "player")).toBeNull();
	});
});
