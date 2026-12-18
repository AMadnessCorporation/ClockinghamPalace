import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export type WebSocketConnection = {
	send: (text: string) => void;
	close: (code?: number) => void;
	onMessage: (handler: (text: string) => void) => void;
	onClose: (handler: () => void) => void;
	isClosed: () => boolean;
};

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_BUFFERED_BYTES = 64 * 1024;

function encodeFrame(opcode: number, payload: Buffer): Buffer {
	const length = payload.length;
	let header: Buffer;
	if (length < 126) {
		header = Buffer.from([0x80 | opcode, length]);
	} else if (length < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(length, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(length), 2);
	}
	return Buffer.concat([header, payload]);
}

function closePayload(code: number): Buffer {
	const payload = Buffer.alloc(2);
	payload.writeUInt16BE(code, 0);
	return payload;
}

export function upgradeWebSocket(
	req: IncomingMessage,
	socket: Duplex,
	head: Buffer,
): WebSocketConnection | null {
	const onEarlyError = () => {
		socket.destroy();
	};
	socket.on("error", onEarlyError);
	const key = req.headers["sec-websocket-key"];
	if (typeof key !== "string" || !key) {
		socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
		socket.destroy();
		return null;
	}
	const accept = createHash("sha1")
		.update(key + WS_GUID)
		.digest("base64");
	socket.write(
		"HTTP/1.1 101 Switching Protocols\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			`Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
	);

	let buffer: Buffer = Buffer.alloc(0);
	let fragments: Buffer[] = [];
	let fragmentLength = 0;
	let fragmentOpcode: number | null = null;
	let closed = false;
	let messageHandler: ((text: string) => void) | null = null;
	let closeHandler: (() => void) | null = null;
	const pending: string[] = [];

	const emitClose = () => {
		if (closeHandler) {
			closeHandler();
			closeHandler = null;
		}
	};

	const endSocket = () => {
		try {
			socket.end();
		} catch {
			socket.destroy();
		}
	};

	const markClosed = () => {
		closed = true;
		pending.length = 0;
	};

	const closeWith = (code: number) => {
		if (closed) return;
		markClosed();
		try {
			socket.write(encodeFrame(0x8, closePayload(code)));
		} catch {
			// Socket already gone.
		}
		endSocket();
		emitClose();
	};

	const sendText = (text: string) => {
		if (closed) return;
		if (socket.writableLength > MAX_BUFFERED_BYTES) {
			closeWith(1008);
			return;
		}
		try {
			socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
		} catch {
			closeWith(1006);
		}
	};

	const emitText = (text: string) => {
		if (messageHandler) {
			messageHandler(text);
		} else if (pending.length < 8) {
			pending.push(text);
		}
	};

	const handleFrame = (fin: boolean, opcode: number, payload: Buffer) => {
		if (opcode === 0x0) {
			if (fragmentOpcode === null) {
				closeWith(1002);
				return;
			}
			fragmentLength += payload.length;
			if (fragmentLength > MAX_PAYLOAD_BYTES) {
				closeWith(1009);
				return;
			}
			fragments.push(payload);
			if (fin) {
				const full = Buffer.concat(fragments);
				const messageOpcode = fragmentOpcode;
				fragments = [];
				fragmentLength = 0;
				fragmentOpcode = null;
				if (messageOpcode === 0x1) emitText(full.toString("utf8"));
			}
			return;
		}
		if (opcode === 0x1) {
			if (fragmentOpcode !== null) {
				closeWith(1002);
				return;
			}
			if (fin) {
				emitText(payload.toString("utf8"));
			} else {
				fragmentOpcode = 0x1;
				fragmentLength = payload.length;
				fragments = [payload];
			}
			return;
		}
		if (opcode === 0x8) {
			if (closed) return;
			markClosed();
			try {
				const reply =
					payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0);
				socket.write(encodeFrame(0x8, reply));
			} catch {
				// Socket already gone.
			}
			endSocket();
			emitClose();
			return;
		}
		if (opcode === 0x9) {
			if (!closed) {
				try {
					socket.write(encodeFrame(0xa, payload));
				} catch {
					closeWith(1006);
				}
			}
			return;
		}
		if (opcode === 0xa) return;
		closeWith(1002);
	};

	const drain = () => {
		while (!closed && buffer.length >= 2) {
			const first = buffer[0];
			const second = buffer[1];
			const fin = (first & 0x80) !== 0;
			const opcode = first & 0x0f;
			const masked = (second & 0x80) !== 0;
			if ((first & 0x70) !== 0) {
				closeWith(1002);
				return;
			}
			const rawLength = second & 0x7f;
			if (opcode >= 0x8 && (!fin || rawLength > 125)) {
				closeWith(1002);
				return;
			}
			let length = rawLength;
			let offset = 2;
			if (length === 126) {
				if (buffer.length < 4) return;
				length = buffer.readUInt16BE(2);
				offset = 4;
			} else if (length === 127) {
				if (buffer.length < 10) return;
				const bigLength = buffer.readBigUInt64BE(2);
				if (bigLength > BigInt(MAX_PAYLOAD_BYTES)) {
					closeWith(1009);
					return;
				}
				length = Number(bigLength);
				offset = 10;
			}
			if (length > MAX_PAYLOAD_BYTES) {
				closeWith(1009);
				return;
			}
			if (!masked) {
				closeWith(1002);
				return;
			}
			if (buffer.length < offset + 4) return;
			const mask = buffer.subarray(offset, offset + 4);
			offset += 4;
			if (buffer.length < offset + length) return;
			const payload = Buffer.from(buffer.subarray(offset, offset + length));
			for (let i = 0; i < payload.length; i += 1) {
				payload[i] ^= mask[i % 4];
			}
			buffer = buffer.subarray(offset + length);
			handleFrame(fin, opcode, payload);
		}
	};

	const onData = (chunk: Buffer) => {
		if (closed) return;
		buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
		drain();
	};

	socket.off("error", onEarlyError);
	socket.on("data", onData);
	socket.on("close", () => {
		markClosed();
		emitClose();
	});
	socket.on("error", () => {
		markClosed();
		socket.destroy();
		emitClose();
	});
	socket.on("end", () => {
		markClosed();
		emitClose();
	});

	const connection: WebSocketConnection = {
		send: sendText,
		close(code = 1000) {
			closeWith(code);
		},
		onMessage(handler) {
			messageHandler = handler;
			if (closed) {
				pending.length = 0;
				return;
			}
			for (const text of pending.splice(0)) {
				if (closed) {
					pending.length = 0;
					return;
				}
				handler(text);
			}
		},
		onClose(handler) {
			if (closed) {
				handler();
				return;
			}
			closeHandler = handler;
		},
		isClosed() {
			return closed;
		},
	};

	if (head.length > 0) onData(head);
	return connection;
}
