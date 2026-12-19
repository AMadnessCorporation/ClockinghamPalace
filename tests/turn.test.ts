import { describe, expect, it } from "vitest";
import {
	buildIceServers,
	createIceServerSource,
	createSignalingHub,
	type IceServerConfig,
	iceOptionsFromEnv,
} from "../packages/host/src/comms.js";

type WelcomeMessage = {
	type: string;
	iceServers?: IceServerConfig[];
	[key: string]: unknown;
};

async function waitForMessage(
	inbox: Record<string, unknown>[],
	predicate: (message: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		const found = inbox.find(predicate);
		if (found) return found;
		await new Promise((resolveTick) => setTimeout(resolveTick, 0));
	}
	throw new Error("Timed out waiting for a comms message");
}

function isWelcome(message: Record<string, unknown>): boolean {
	return message.type === "comms_welcome";
}

function urlsOf(servers: IceServerConfig[]): string[] {
	return servers.flatMap((server) =>
		Array.isArray(server.urls) ? server.urls : [server.urls],
	);
}

function turnServersOf(servers: IceServerConfig[]): IceServerConfig[] {
	return servers.filter((server) =>
		(urlsOf([server]) as string[]).some((url) => /^turns?:/i.test(url)),
	);
}

describe("M0.9 TURN: host ICE server configuration", () => {
	it("gives clients only STUN when no TURN is configured", async () => {
		const options = iceOptionsFromEnv({});
		const hub = createSignalingHub({
			iceServers: createIceServerSource(options),
		});
		const inbox: Record<string, unknown>[] = [];
		hub.addPeer((message) => inbox.push(message as Record<string, unknown>));

		const welcome = (await waitForMessage(inbox, isWelcome)) as WelcomeMessage;
		const servers = welcome.iceServers ?? [];
		const urls = urlsOf(servers);
		expect(urls.some((url) => /^stuns?:stun\.cloudflare\.com/i.test(url))).toBe(
			true,
		);
		expect(urls.some((url) => /^stuns?:stun\.l\.google\.com/i.test(url))).toBe(
			true,
		);
		expect(urls.some((url) => /^turns?:/i.test(url))).toBe(false);
		expect(
			servers.every(
				(server) => server.username === undefined && server.credential === undefined,
			),
		).toBe(true);
	});

	it("gives clients the configured TURN_URLS with static credentials", async () => {
		const options = iceOptionsFromEnv({
			TURN_URLS:
				"turn:turn.example.test:3478?transport=udp, turns:turn.example.test:5349?transport=tcp",
			TURN_USERNAME: "table-turn-user",
			TURN_CREDENTIAL: "table-turn-pass",
		});
		const hub = createSignalingHub({
			iceServers: createIceServerSource(options),
		});
		const inbox: Record<string, unknown>[] = [];
		hub.addPeer((message) => inbox.push(message as Record<string, unknown>));

		const welcome = (await waitForMessage(inbox, isWelcome)) as WelcomeMessage;
		const servers = welcome.iceServers ?? [];
		const urls = urlsOf(servers);
		expect(urls.some((url) => /^stuns?:/i.test(url))).toBe(true);
		expect(urls).toContain("turn:turn.example.test:3478?transport=udp");
		expect(urls).toContain("turns:turn.example.test:5349?transport=tcp");

		const turnServers = turnServersOf(servers);
		expect(turnServers.length).toBeGreaterThan(0);
		expect(urlsOf(turnServers)).toEqual(
			expect.arrayContaining([
				"turn:turn.example.test:3478?transport=udp",
				"turns:turn.example.test:5349?transport=tcp",
			]),
		);
		for (const server of turnServers) {
			expect(server.username).toBe("table-turn-user");
			expect(server.credential).toBe("table-turn-pass");
		}
	});

	it("builds static TURN servers directly from TURN_URLS options", () => {
		const servers = buildIceServers({
			turnUrls: ["turn:turn.example.test:3478"],
			turnUsername: "alice",
			turnCredential: "secret-pass",
		});
		expect(urlsOf(servers)).toEqual(
			expect.arrayContaining(["turn:turn.example.test:3478"]),
		);
		expect(turnServersOf(servers)[0]).toEqual(
			expect.objectContaining({
				username: "alice",
				credential: "secret-pass",
			}),
		);
	});

	it("mints short-lived Cloudflare credentials per player from a mocked API and never sends the key to clients", async () => {
		const keyId = "cf-turn-key-id";
		const apiToken = "cf-turn-api-token-secret";
		const requests: Array<{
			url: string;
			method: string;
			authorization: string | null;
			body: unknown;
		}> = [];
		let mintCount = 0;

		const fakeFetch = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const headers = new Headers(init?.headers);
			requests.push({
				url,
				method: init?.method ?? "GET",
				authorization: headers.get("authorization"),
				body:
					typeof init?.body === "string"
						? (JSON.parse(init.body) as unknown)
						: null,
			});
			mintCount += 1;
			return new Response(
				JSON.stringify({
					iceServers: {
						urls: [
							"stun:stun.cloudflare.com:3478",
							"turn:turn.cloudflare.com:3478?transport=udp",
							"turns:turn.cloudflare.com:443?transport=tcp",
						],
						username: `minted-user-${mintCount}-1700000000`,
						credential: `minted-credential-${mintCount}`,
					},
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const options = iceOptionsFromEnv({
			TURN_KEY_ID: keyId,
			TURN_KEY_API_TOKEN: apiToken,
		});
		const hub = createSignalingHub({
			iceServers: createIceServerSource(options, { fetch: fakeFetch }),
		});
		hub.setPolicy(() => true);

		const inboxA: Record<string, unknown>[] = [];
		const inboxB: Record<string, unknown>[] = [];
		hub.addPeer((message) => inboxA.push(message as Record<string, unknown>));
		// The host applies the comms policy right after addPeer returns; the
		// welcome must still be the first message so the client keeps the policy.
		hub.setPolicy(() => true);
		const welcomeA = (await waitForMessage(
			inboxA,
			isWelcome,
		)) as WelcomeMessage;

		hub.addPeer((message) => inboxB.push(message as Record<string, unknown>));
		hub.setPolicy(() => true);
		const welcomeB = (await waitForMessage(
			inboxB,
			isWelcome,
		)) as WelcomeMessage;

		expect(inboxA[0]?.type).toBe("comms_welcome");
		expect(inboxB[0]?.type).toBe("comms_welcome");
		expect(requests).toHaveLength(2);
		for (const request of requests) {
			expect(request.method).toBe("POST");
			expect(request.url).toBe(
				`https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate`,
			);
			expect(request.authorization).toBe(`Bearer ${apiToken}`);
			const body = request.body as { ttl?: unknown };
			expect(typeof body.ttl).toBe("number");
			expect(body.ttl as number).toBeGreaterThan(0);
			expect(body.ttl as number).toBeLessThanOrEqual(86_400);
		}

		const serversA = welcomeA.iceServers ?? [];
		const serversB = welcomeB.iceServers ?? [];
		for (const servers of [serversA, serversB]) {
			const turnServers = turnServersOf(servers);
			expect(turnServers.length).toBeGreaterThan(0);
			expect(urlsOf(turnServers)).toEqual(
				expect.arrayContaining([
					"turn:turn.cloudflare.com:3478?transport=udp",
					"turns:turn.cloudflare.com:443?transport=tcp",
				]),
			);
			expect(turnServers[0]?.username).toMatch(/^minted-user-\d+-1700000000$/);
			expect(turnServers[0]?.credential).toMatch(/^minted-credential-\d+$/);
		}
		expect(turnServersOf(serversA)[0]?.username).toBe(
			"minted-user-1-1700000000",
		);
		expect(turnServersOf(serversB)[0]?.username).toBe(
			"minted-user-2-1700000000",
		);

		const sentToClients = JSON.stringify([inboxA, inboxB]);
		expect(sentToClients).not.toContain(apiToken);
		expect(sentToClients).not.toContain(keyId);
	});

	it("falls back to STUN-only when Cloudflare credential minting fails, without leaking the key", async () => {
		const keyId = "cf-turn-key-id";
		const apiToken = "cf-turn-api-token-secret";
		const fakeFetch = (async () => {
			throw new Error("Cloudflare unavailable");
		}) as typeof fetch;

		const options = iceOptionsFromEnv({
			TURN_KEY_ID: keyId,
			TURN_KEY_API_TOKEN: apiToken,
		});
		const hub = createSignalingHub({
			iceServers: createIceServerSource(options, { fetch: fakeFetch }),
		});
		const inbox: Record<string, unknown>[] = [];
		hub.addPeer((message) => inbox.push(message as Record<string, unknown>));

		const welcome = (await waitForMessage(inbox, isWelcome)) as WelcomeMessage;
		const servers = welcome.iceServers ?? [];
		const urls = urlsOf(servers);
		expect(urls.some((url) => /^stuns?:/i.test(url))).toBe(true);
		expect(urls.some((url) => /^turns?:/i.test(url))).toBe(false);

		const sentToClients = JSON.stringify(inbox);
		expect(sentToClients).not.toContain(apiToken);
		expect(sentToClients).not.toContain(keyId);
	});
});
