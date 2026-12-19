import { expect } from "@playwright/test";

type CapturedWire = {
	wsFrames: string[];
	apiBodies: string[];
};

type Hit = {
	path: string;
	value: string;
	allowed: boolean;
	name?: string;
};

function walk(
	value: unknown,
	path: Array<string | number>,
	hits: Hit[],
	names: string[],
	participantRole: string | null,
): void {
	if (typeof value === "string") {
		const last = path[path.length - 1];
		const index = path[path.length - 2];
		const listKey = path[path.length - 3];
		const underParticipants =
			listKey === "participants" && typeof index === "number";
		const matchedName = names.find((name) => value.includes(name));
		if (matchedName) {
			const allowed =
				underParticipants &&
				last === "name" &&
				participantRole === "spectator" &&
				names.includes(value);
			hits.push({ path: path.join("."), value, allowed, name: matchedName });
		}
		if (value === "spectator") {
			const allowed =
				underParticipants && last === "role" && participantRole === "spectator";
			hits.push({ path: path.join("."), value, allowed });
		}
		return;
	}
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index += 1) {
			walk(value[index], [...path, index], hits, names, participantRole);
		}
		return;
	}
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const isParticipant =
			path[path.length - 2] === "participants" &&
			typeof path[path.length - 1] === "number";
		const role =
			isParticipant && typeof record.role === "string"
				? record.role
				: participantRole;
		for (const [key, child] of Object.entries(record)) {
			if (names.some((name) => key.includes(name))) {
				hits.push({
					path: [...path, key].join("."),
					value: key,
					allowed: false,
				});
			}
			walk(child, [...path, key], hits, names, isParticipant ? role : null);
		}
	}
}

export function expectSpectatorsOnlyInUsersOverlayData(
	capture: CapturedWire,
	names: string[],
): void {
	const hits: Hit[] = [];
	for (const raw of [...capture.wsFrames, ...capture.apiBodies]) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			for (const name of names) {
				expect(raw, "non-JSON wire mentions a spectator name").not.toContain(
					name,
				);
			}
			expect(raw, "non-JSON wire mentions spectator role").not.toContain(
				'"spectator"',
			);
			continue;
		}
		walk(parsed, [], hits, names, null);
	}
	const leaks = hits.filter((hit) => !hit.allowed);
	expect(
		leaks,
		"spectator data reached a player outside the Users overlay participant list",
	).toEqual([]);
	for (const name of names) {
		expect(
			hits.some((hit) => hit.allowed && hit.name === name),
			`player receives ${name} in the Users overlay data`,
		).toBe(true);
	}
}
