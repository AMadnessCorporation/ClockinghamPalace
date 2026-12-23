import { seatRemindersElement } from "./board-reminders.js";
import { seatAction, sendChat, sendCommand } from "./commands.js";
import type { CommsSnapshot } from "./comms/index.js";
import { el, isPhoneViewport } from "./dom.js";
import {
	consumeVoteLockPulse,
	handleNominationSeatPick,
	pointingAngle,
	pointingFrozen,
	prepareVoteLockPulses,
} from "./nominations.js";
import { ensureReferenceLoaded, guessedCharacterForSeat } from "./reference.js";
import { renderJoinedView } from "./render-bus.js";
import { initials, seatPlayerName } from "./shared.js";
import { app } from "./state.js";
import { createTile, mutedMarker, participantSpeaking } from "./tiles.js";
import type {
	CharacterToken,
	PointingView,
	ProjectedSeat,
	PublicParticipant,
	PublicTableState,
} from "./types.js";

export function seatTokenElement(
	testid: string,
	character: CharacterToken,
	onClick?: (event: MouseEvent) => void,
	id?: string,
): HTMLElement {
	const token = el(
		"div",
		`seat-token has-character team-${character.type}`,
	);
	if (id) token.id = id;
	token.dataset.testid = testid;
	token.dataset.characterId = character.id;
	token.append(el("span", "seat-character", character.name));
	if (onClick) {
		token.classList.add("clickable");
		token.addEventListener("click", onClick);
	}
	return token;
}

export function appendStorytellerTokens(
	tile: HTMLElement,
	seatNumber: number,
	seatData: ProjectedSeat | undefined,
	reveal?: { active: boolean; revealed: boolean },
): void {
	if (!seatData?.character) return;
	if (reveal?.active) return;
	const official = seatTokenElement(
		"token-official",
		seatData.character,
		undefined,
		`token-official-${seatNumber}`,
	);
	official.classList.add("clickable");
	tile.append(official);
}

function openNightCardForSeat(
	seatNumber: number,
	fallbackName?: string,
): void {
	app.seatMenuSeat = null;
	const latestName =
		app.current?.state.participants.find(
			(participant) =>
				participant.role === "player" &&
				participant.seatNumber === seatNumber,
		)?.name ??
		fallbackName ??
		"";
	app.nightCardDialog = {
		seatNumber,
		recipients: [{ name: latestName, seatNumber }],
		message: [],
		pickerOpen: false,
		characterPickerOpen: false,
	};
	ensureReferenceLoaded();
	renderJoinedView();
}

function handlePlayerTileClick(seatNumber: number): void {
	const latest = app.current?.state;
	if (!latest) return;
	const meNow = latest.participants.find(
		(participant) =>
			participant.name === app.current?.name &&
			participant.role === app.current?.role,
	);
	const mySeat = meNow?.seatNumber ?? null;
	const occupant = latest.participants.find(
		(participant) =>
			participant.role === "player" && participant.seatNumber === seatNumber,
	);
	if (!occupant) return;
	if (app.playerNightPickMode && app.playerNightPanelOpen) {
		const index = app.playerNightResponse.findIndex(
			(chip) => chip.kind === "player" && chip.name === occupant.name,
		);
		if (index >= 0) app.playerNightResponse.splice(index, 1);
		else {
			app.playerNightResponse.push({
				kind: "player",
				name: occupant.name,
			});
		}
		renderJoinedView();
		return;
	}
	if (mySeat === seatNumber) {
		if (latest.gameStarted !== true) {
			app.storytellerMenuName = null;
			app.seatMenuSeat = app.seatMenuSeat === seatNumber ? null : seatNumber;
			renderJoinedView();
			return;
		}
		if (latest.nomination) {
			const ownVote = latest.nomination.votes?.[seatNumber];
			const seatData = latest.seats?.find(
				(seat) => seat.seatNumber === seatNumber,
			);
			const blocked =
				(seatData?.ghostVoteUsed === true &&
					latest.nomination.exile !== true) ||
				latest.nomination.ineligibleSeats?.includes(seatNumber) === true;
			if (
				(!latest.nomination.locked || ownVote) &&
				ownVote?.counted !== true &&
				latest.nomination.complete !== true &&
				!blocked
			) {
				sendCommand("nomination.hand", {
					raised: !(ownVote?.raised ?? false),
				});
			}
			return;
		}
		if ((latest.nightCards?.length ?? 0) > 0) {
			app.playerNightPanelOpen = true;
			renderJoinedView();
			return;
		}
		sendCommand("nomination.hand", {
			raised: latest.raisedHands?.includes(seatNumber) !== true,
		});
		return;
	}
	const pointing = latest.pointing;
	if (
		pointing &&
		mySeat !== null &&
		pointing.eligibleSeats.includes(mySeat)
	) {
		// A frozen round ignores the click instead of opening a seat menu.
		if (pointingFrozen(pointing)) return;
		const mine = pointing.points.find(
			(point) => point.seatNumber === mySeat,
		);
		if (mine && mine.targetSeat === seatNumber) {
			sendCommand("pointing.withdraw", {});
		} else {
			sendCommand("pointing.point", { targetSeat: seatNumber });
		}
		return;
	}
	app.storytellerMenuName = null;
	app.seatMenuSeat = app.seatMenuSeat === seatNumber ? null : seatNumber;
	renderJoinedView();
}

export function renderSeatElements(
	board: HTMLElement,
	state: PublicTableState,
	me: PublicParticipant,
	pointing: PointingView | undefined,
	audioSnapshot: CommsSnapshot | undefined,
	selfSpeaking: boolean,
	speakingPeerIds: string[],
): HTMLElement[] {
	const seatElements: HTMLElement[] = [];
	const reducedMotion =
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	prepareVoteLockPulses(state.nomination);
	for (let seatNumber = 1; seatNumber <= state.seatCount; seatNumber += 1) {
		const occupant = state.participants.find(
			(p) => p.role === "player" && p.seatNumber === seatNumber,
		);
		const seatData = state.seats?.find((s) => s.seatNumber === seatNumber);
		const reveal = state.reveal;
		const revealed = reveal?.revealedSeats.includes(seatNumber) === true;
		const revealInProgress =
			reveal !== undefined && reveal.phase !== "countdown";
		const hideSecretVotes =
			me.role === "player" && state.nomination?.secret === true;
		const voteState = hideSecretVotes
			? undefined
			: state.nomination?.votes?.[seatNumber];
		const outsideHand =
			!state.nomination &&
			state.raisedHands?.includes(seatNumber) === true;
		const handRaised =
			outsideHand ||
			Boolean(voteState && !voteState.counted && voteState.raised);
		const seat = el("div", "seat");
		seat.id = `seat-${seatNumber}`;
		seat.dataset.testid = "seat";
		seat.dataset.seat = String(seatNumber);
		seat.dataset.occupied = occupant ? "true" : "false";
		if (reveal) seat.dataset.revealed = revealed ? "true" : "false";
		seat.setAttribute("role", "group");
		const inConversation =
			occupant !== undefined &&
			(state.conversations ?? []).some((conversation) =>
				conversation.members.some(
					(member) =>
						member.role === "player" && member.name === occupant.name,
				),
			);
		const seatLabel = occupant
			? `Seat ${seatNumber}: ${occupant.name}${occupant.pronouns ? ` (${occupant.pronouns})` : ""}${inConversation ? ", in a private conversation" : ""}`
			: `Seat ${seatNumber}: empty`;
		seat.setAttribute(
			"aria-label",
			handRaised ? `${seatLabel}, hand raised` : seatLabel,
		);
		if (state.seatCount >= 14) seat.classList.add("dense");

		if (occupant) {
			const isMine = occupant.name === me.name && me.role === "player";
			const tile = createTile(
				me.role === "storyteller" ? "button" : "div",
				"seat-tile occupied",
				{
					speaking: participantSpeaking(
						occupant,
						me,
						selfSpeaking,
						speakingPeerIds,
					),
					mine: isMine,
					picked:
						me.role === "player" &&
						app.playerNightResponse.some(
							(chip) =>
								chip.kind === "player" &&
								chip.name === occupant.name,
						),
					conversation: inConversation,
				},
			);
			tile.id = `seat-tile-${seatNumber}`;
			tile.dataset.testid = "seat-tile";
			if (tile instanceof HTMLButtonElement) {
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				tile.addEventListener("click", () => {
					app.storytellerMenuName = null;
					const currentReveal = app.current?.state.reveal;
					const currentRevealInProgress =
						currentReveal !== undefined &&
						currentReveal.phase !== "countdown";
					const currentRevealed =
						currentReveal?.revealedSeats.includes(seatNumber) === true;
					if (currentRevealInProgress && !currentRevealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
			} else if (me.role === "player") {
				tile.addEventListener("click", () =>
					handlePlayerTileClick(seatNumber),
				);
			}
			tile.append(el("span", "seat-initials", initials(occupant.name)));
			if (state.dayHighest?.nomineeSeat === seatNumber) {
				const badge = el("span", "on-block-badge", "On the block");
				badge.id = `on-block-badge-${seatNumber}`;
				badge.dataset.testid = "on-block-badge";
				tile.append(badge);
			}
			if (me.role === "storyteller") {
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
			}
			const ownCharacter = seatData?.character ?? seatData?.shownCharacter;
			if (
				isMine &&
				me.role === "player" &&
				ownCharacter &&
				!revealInProgress
			) {
				tile.append(
					seatTokenElement(
						"token-own",
						ownCharacter,
						undefined,
						`token-own-${seatNumber}`,
					),
				);
			}
			const publicCharacter =
				me.role !== "storyteller" &&
				!isMine &&
				!revealInProgress
					? seatData?.character
					: undefined;
			if (publicCharacter) {
				tile.append(
					seatTokenElement(
						"token-character",
						publicCharacter,
						undefined,
						`token-character-${seatNumber}`,
					),
				);
			}
			if (me.role === "player" && !isMine && !publicCharacter) {
				const guessedId = guessedCharacterForSeat(
					state,
					me,
					occupant.name,
				);
				const guessedCharacter = guessedId
					? app.referenceCharacters.find(
							(character) => character.id === guessedId,
						)
					: undefined;
				const guessedName = guessedId
					? (guessedCharacter?.name ?? guessedId)
					: null;
				const guessToken = el(
					"div",
					guessedCharacter
						? `seat-token has-character clickable guess-token team-${guessedCharacter.team}`
						: "seat-token clickable guess-token",
				);
				guessToken.id = `guess-token-${seatNumber}`;
				guessToken.dataset.testid = "guess-token";
				guessToken.setAttribute("role", "button");
				guessToken.setAttribute(
					"aria-label",
					guessedName
						? `Guess ${occupant.name}: ${guessedName}`
						: `Guess ${occupant.name}`,
				);
				if (guessedName) {
					guessToken.append(
						el("span", "seat-character", guessedName),
					);
				}
				guessToken.addEventListener("click", (event) => {
					const latest = app.current?.state;
					const meNow = latest?.participants.find(
						(participant) =>
							participant.name === app.current?.name &&
							participant.role === app.current?.role,
					);
					const mySeat = meNow?.seatNumber ?? null;
					const latestPointing = latest?.pointing;
					const pointingOwn =
						latestPointing &&
						mySeat !== null &&
						latestPointing.eligibleSeats.includes(mySeat) &&
						!pointingFrozen(latestPointing);
					if (
						pointingOwn ||
						(app.playerNightPickMode && app.playerNightPanelOpen)
					) {
						return;
					}
					event.stopPropagation();
					event.preventDefault();
					app.seatMenuSeat = null;
					app.guessPickerSeat = seatNumber;
					ensureReferenceLoaded();
					renderJoinedView();
				});
				tile.append(guessToken);
			}
			const nameplate = el("div", "seat-nameplate");
			nameplate.id = `seat-nameplate-${seatNumber}`;
			nameplate.dataset.testid = "seat-nameplate";
			nameplate.append(el("span", "seat-name", occupant.name));
			if (occupant.pronouns) {
				nameplate.append(
					el("span", "seat-pronouns", occupant.pronouns),
				);
			}
			if (isMine && (audioSnapshot?.deafened ?? false)) {
				const indicator = el("span", "deafened-indicator", "Deafened");
				indicator.dataset.testid = "deafened-indicator";
				nameplate.append(indicator);
			}
			tile.append(nameplate);
			if (occupant.muted === true) tile.append(mutedMarker());
			if (occupant.disconnected === true) {
				const icon = el("span", "disconnected-icon", "!");
				icon.dataset.testid = "disconnected-icon";
				icon.setAttribute("aria-label", "Disconnected");
				icon.title = "Disconnected";
				tile.append(icon);
			}
			if (app.chatIconsOpen && me.role !== "spectator" && !isMine) {
				const addIcon = (
					testid: string,
					label: string,
					className: string,
					onClick: () => void,
				) => {
					const tag = tile instanceof HTMLButtonElement ? "span" : "button";
					const icon = el(tag, `seat-chat-icon ${className}`, label);
					if (icon instanceof HTMLButtonElement) {
						icon.type = "button";
					} else {
						icon.setAttribute("role", "button");
						icon.tabIndex = 0;
					}
					icon.id = `${testid}-${seatNumber}`;
					icon.dataset.testid = testid;
					icon.setAttribute("aria-label", label);
					icon.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						onClick();
					});
					tile.append(icon);
				};
				if (!(me.role === "player" && state.phase === "night")) {
					addIcon(
						"chat-bubble",
						"Chat",
						"chat-bubble",
						() => {
							const latestName =
								app.current?.state.participants.find(
									(participant) =>
										participant.role === "player" &&
										participant.seatNumber === seatNumber,
								)?.name ?? occupant.name;
							sendChat("request", { toName: latestName });
							app.chatIconsOpen = false;
							renderJoinedView();
						},
					);
				}
				const neighbour =
					me.role === "storyteller" ||
					(me.seatNumber !== null &&
						(Math.abs(me.seatNumber - seatNumber) === 1 ||
							(me.seatNumber === 1 && seatNumber === state.seatCount) ||
							(me.seatNumber === state.seatCount && seatNumber === 1)));
				if (neighbour) {
					addIcon(
						"whisper-envelope",
						"Whisper",
						"whisper-envelope",
						() => {
							const latestName =
								app.current?.state.participants.find(
									(participant) =>
										participant.role === "player" &&
										participant.seatNumber === seatNumber,
								)?.name ?? occupant.name;
							app.chatIconsOpen = false;
							app.activeTextTab = latestName;
							app.textTabChosen = true;
							app.textDraft = "";
							app.focusTextInput = true;
							if (isPhoneViewport()) {
								app.sheetOpen = true;
								app.voiceTab = "text";
								app.sidebarHidden = false;
							}
							renderJoinedView();
						},
					);
				}
			}
			if (
				seatData?.awake === true ||
				(state.phase === "night" && seatData?.cardWaiting === true)
			) {
				const eye = el("span", "awake-eye", "👁");
				eye.id = `awake-eye-${seatNumber}`;
				if (me.role !== "storyteller") {
					eye.dataset.testid = "awake-eye";
					eye.setAttribute("aria-label", "Awake");
					tile.append(eye);
				} else {
					const eyeButton = el("span", "awake-eye-hit");
					eyeButton.id = `awake-eye-hit-${seatNumber}`;
					eyeButton.dataset.testid = "awake-eye";
					eyeButton.setAttribute("role", "button");
					eyeButton.tabIndex = 0;
					eyeButton.setAttribute("aria-label", "Open night card");
					eyeButton.addEventListener("click", (event) => {
						event.stopPropagation();
						event.preventDefault();
						openNightCardForSeat(seatNumber, occupant.name);
					});
					eyeButton.addEventListener("keydown", (event) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						event.stopPropagation();
						eyeButton.click();
					});
					tile.append(eye, eyeButton);
				}
			}
			seat.append(tile);
		} else {
			const claimable = seatData?.claimable === true;
			const seatedPlayer =
				me.role === "player" && me.seatNumber !== null;
			const spectator =
				me.role === "spectator" && me.seatNumber === null;
			const playerMayClaim =
				seatedPlayer && state.seatingLocked !== true;
			const spectatorMayClaim =
				spectator &&
				(state.seatingLocked !== true || claimable);
			const showClaimButton = playerMayClaim || spectatorMayClaim;
			const hideClaimText =
				me.role !== "storyteller" &&
				state.seatingLocked === true &&
				!showClaimButton;
			const content = hideClaimText
				? [el("span", "seat-label", `Seat ${seatNumber}`)]
				: [
						el("span", "seat-label", `Seat ${seatNumber}`),
						el("span", "seat-claim", "click to claim"),
					];
			if (showClaimButton) {
				const tile = el("button", "seat-tile empty");
				tile.id = `seat-tile-${seatNumber}`;
				tile.dataset.testid = "seat-tile";
				tile.dataset.action = "claim";
				tile.dataset.seat = String(seatNumber);
				tile.type = "button";
				tile.setAttribute("aria-label", `Claim seat ${seatNumber}`);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", (event) => {
					if (app.playerNightPickMode && app.playerNightPanelOpen) {
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					void seatAction("seat.claim", { seatNumber });
				});
				seat.append(tile);
			} else if (me.role === "storyteller") {
				const tile = el("button", "seat-tile empty");
				tile.id = `seat-tile-${seatNumber}`;
				tile.dataset.testid = "seat-tile";
				tile.type = "button";
				tile.setAttribute(
					"aria-label",
					revealInProgress
						? revealed
							? `Seat ${seatNumber} revealed`
							: `Reveal seat ${seatNumber}`
						: `Edit tokens for seat ${seatNumber}`,
				);
				appendStorytellerTokens(
					tile,
					seatNumber,
					seatData,
					revealInProgress
						? { active: true, revealed }
						: undefined,
				);
				for (const node of content) tile.append(node);
				tile.addEventListener("click", () => {
					app.storytellerMenuName = null;
					const currentReveal = app.current?.state.reveal;
					const currentRevealInProgress =
						currentReveal !== undefined &&
						currentReveal.phase !== "countdown";
					const currentRevealed =
						currentReveal?.revealedSeats.includes(seatNumber) === true;
					if (currentRevealInProgress && !currentRevealed) {
						app.seatMenuSeat = null;
						sendCommand("reveal.seat", { seatNumber });
						return;
					}
					if (handleNominationSeatPick(seatNumber)) return;
					app.seatMenuSeat =
						app.seatMenuSeat === seatNumber ? null : seatNumber;
					renderJoinedView();
				});
				seat.append(tile);
			} else {
				const tile = el("div", "seat-tile empty");
				tile.id = `seat-tile-${seatNumber}`;
				tile.dataset.testid = "seat-tile";
				for (const node of content) tile.append(node);
				seat.append(tile);
			}
		}
		if (pointing) {
			const point = pointing.points.find(
				(candidate) => candidate.seatNumber === seatNumber,
			);
			if (point) {
				const hand = el("span", "pointing-hand");
				hand.id = `pointing-hand-${seatNumber}`;
				hand.dataset.testid = "pointing-hand";
				hand.dataset.targetSeat = String(point.targetSeat);
				hand.style.transform = `rotate(${pointingAngle(seatNumber, point.targetSeat, state.seatCount)}deg)`;
				hand.setAttribute("role", "img");
				hand.setAttribute(
					"aria-label",
					`Pointing at ${seatPlayerName(state, point.targetSeat)}`,
				);
				const ns = "http://www.w3.org/2000/svg";
				const svg = document.createElementNS(ns, "svg");
				svg.setAttribute("viewBox", "0 0 24 24");
				svg.setAttribute("aria-hidden", "true");
				svg.setAttribute("focusable", "false");
				svg.classList.add("pointing-hand-icon");
				const finger = document.createElementNS(ns, "rect");
				finger.setAttribute("x", "10.25");
				finger.setAttribute("y", "2");
				finger.setAttribute("width", "3.5");
				finger.setAttribute("height", "11");
				finger.setAttribute("rx", "1.75");
				const palm = document.createElementNS(ns, "path");
				palm.setAttribute(
					"d",
					"M10 9.5h5.5a3 3 0 0 1 3 3v3.5A5 5 0 0 1 13.5 21h-2.2a4.5 4.5 0 0 1-3.5-1.7l-3-3.9a1.6 1.6 0 0 1 2.3-2.1l2.9 2.2V9.5Z",
				);
				svg.append(finger, palm);
				hand.append(svg);
				seat.append(hand);
			} else if (pointing.eligibleSeats.includes(seatNumber)) {
				const mark = el("span", "pointing-x", "X");
				mark.id = `pointing-x-${seatNumber}`;
				mark.dataset.testid = "pointing-x";
				mark.setAttribute("aria-label", "Has not pointed");
				seat.append(mark);
			}
		}
		if (revealInProgress) {
			if (revealed) {
				if (seatData?.revealedCharacter) {
					seat.append(
						seatTokenElement(
							"token-reveal",
							seatData.revealedCharacter,
							undefined,
							`token-reveal-${seatNumber}`,
						),
					);
				}
			} else if (occupant) {
				const faceDown = el("div", "seat-token token-face-down");
				faceDown.id = `token-face-down-${seatNumber}`;
				faceDown.dataset.testid = "token-face-down";
				seat.append(faceDown);
			}
		}
		if (seatData?.shrouded) {
			const shroud = el("div", "shroud");
			shroud.id = `shroud-${seatNumber}`;
			shroud.dataset.testid = "shroud";
			shroud.setAttribute("aria-hidden", "true");
			seat.append(shroud);
		}
		if (seatData?.ghostVoteUsed === true) {
			const ghostToken = el("span", "ghost-vote-token");
			ghostToken.id = `ghost-vote-token-${seatNumber}`;
			ghostToken.dataset.testid = "ghost-vote-token";
			ghostToken.setAttribute("aria-label", "Ghost vote used");
			seat.append(ghostToken);
		}
		if (voteState && (voteState.counted || voteState.raised)) {
			const existingBadge = document.querySelector<HTMLElement>(
				`[data-testid="seat"][data-seat="${seatNumber}"] .seat-vote`,
			);
			const badge = el("span", "seat-vote");
			badge.id = `seat-vote-${seatNumber}`;
			if (voteState.counted && voteState.raised) {
				badge.classList.add("seat-vote-count");
				badge.dataset.testid = "seat-vote-count";
				badge.textContent = String(voteState.count ?? "");
			} else if (voteState.counted) {
				badge.classList.add("seat-vote-x");
				badge.dataset.testid = "seat-vote-x";
				badge.textContent = "X";
			} else {
				badge.classList.add("seat-vote-hand");
				badge.dataset.testid = "seat-vote-hand";
				badge.textContent = "✋";
			}
			const shouldPulse =
				voteState.counted === true && consumeVoteLockPulse(seatNumber);
			seat.append(badge);
			if (shouldPulse && !reducedMotion) {
				(existingBadge ?? badge).animate(
					[
						{ transform: "scale(1)" },
						{ transform: "scale(1.35)" },
						{ transform: "scale(1)" },
					],
					{ duration: 260, easing: "ease-out" },
				);
			}
		}
		if (outsideHand) {
			const badge = el("span", "seat-vote seat-vote-hand", "✋");
			badge.dataset.testid = "seat-vote-hand";
			seat.append(badge);
		}
		if (me.role === "storyteller" && seatData?.cardWaiting === true) {
			const waiting = el("div", "card-waiting", "✉");
			waiting.id = `card-waiting-${seatNumber}`;
			waiting.dataset.testid = "card-waiting";
			waiting.setAttribute("role", "button");
			waiting.tabIndex = 0;
			waiting.setAttribute("aria-label", "Open night card");
			waiting.addEventListener("click", (event) => {
				event.stopPropagation();
				event.preventDefault();
				openNightCardForSeat(seatNumber, occupant?.name);
			});
			waiting.addEventListener("keydown", (event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				event.stopPropagation();
				waiting.click();
			});
			seat.append(waiting);
		}
		if (me.role === "storyteller" && seatData?.cardReplied === true) {
			const replied = el("div", "card-replied", "👍");
			replied.id = `card-replied-${seatNumber}`;
			replied.dataset.testid = "card-replied";
			replied.setAttribute("aria-label", "Night card replied");
			seat.append(replied);
		}
		if (me.role === "storyteller" && !revealInProgress) {
			if (app.expandedReminderSeat === seatNumber) {
				seat.classList.add("reminder-open");
			}
			seat.append(
				seatRemindersElement(seatNumber, seatData?.reminders ?? []),
			);
		}
		board.append(seat);
		seatElements.push(seat);
	}
	return seatElements;
}
