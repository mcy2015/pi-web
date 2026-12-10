"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, useCallback, type RefObject } from "react";
import { hasTurnRef, isHiddenCustomMessage, splitFinalAssistantBlocks } from "@/lib/message-display";
import type { AgentMessage, AssistantMessage, CustomMessage, TextContent, UserMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import styles from "./ChatMinimap.module.css";

interface Props {
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured: it never re-renders the minimap. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: the card counts them (#791). Replies on show above the page's first anchor belong to a turn that is one of them. */
  turnsBefore: number;
  /** ChatWindow's getTurnAnchors() over `messages`: the minimap groups and reads refs as it renders. */
  turnAnchors: readonly boolean[];
}

/** The rail's width. The rail floats over the transcript's left edge and takes no space of its
 * own: ChatWindow pads the transcript's column clear of it, and as much again on the right, so
 * the column stays on the chat's centre whether or not the rail shows. */
export const MINIMAP_RAIL_WIDTH = 40;

// The rail is a ruler: one tick per turn, this far apart, the whole row of
// them centred in the chat's height (shrunk to fit when there are many).
const TICK_PITCH = 10;
const TICK_HEIGHT = 2;
const PREVIEW_HIDE_DELAY = 250;
// A jump puts its anchor a third of the way down the list.
const JUMP_ANCHOR_OFFSET = 0.3;
// … and holds it for a short window, see `jumpTo`.
const JUMP_FOLLOW_UP_AT = [400, 900];
const JUMP_FOLLOW_TOLERANCE = 120;
/** The card's top edge sits this far above the tick it previews. */
const CARD_TICK_OFFSET = 3;

export interface AssistantPreview {
  text: string;
  element: HTMLDivElement | null;
}

export interface TurnInfo {
  /** The message that opened the turn; null for a turn whose opening message is on the page
   *  above the messages on show, whose replies the chat shows as its leading segment. */
  userMessage: UserMessage | CustomMessage | null;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
}

interface NodeInfo {
  targetTurn: TurnInfo;
  index: number;
}

interface TickLayout {
  /** The first tick's top, in px inside the rail. */
  top: number;
  pitch: number;
}

function getUserPreview(message: UserMessage | CustomMessage): string {
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** Tool calls in one assistant message. A reply can both answer and call
 *  tools, so this counts blocks rather than text-less messages. */
export function countToolCalls(message: AgentMessage | Partial<AgentMessage>): number {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return 0;
  return message.content.reduce(
    (total, block) => total + (block.type === "toolCall" ? 1 : 0),
    0,
  );
}

/** A reply's markdown as the plain text the card shows: heading marks, list
 *  markers, quotes, emphasis, link syntax and fence lines go; code and table
 *  rows stay as written (code is held out of the stripping and put back).
 *  Underscores inside words stay (identifiers, math). */
export function previewText(markdown: string): string {
  const held: string[] = [];
  const hold = (text: string) => `\u0000${held.push(text) - 1}\u0000`;
  const withoutCode = markdown
    .replace(/^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm, (_match, code: string) => `\n${hold(code.replace(/\s+$/, ""))}\n`)
    .replace(/`([^`\n]+)`/g, (_match, code: string) => hold(code));
  const stripped = withoutCode
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "$1")
    .replace(/(^|[^\w])\*\*([^*\n]+)\*\*(?![\w])/g, "$1$2")
    .replace(/(^|[^\w])__([^_\n]+)__(?![\w])/g, "$1$2")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?![\w])/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, "$1$2")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    // A fence still open (a reply streaming) leaves its line behind.
    .replace(/^[ \t]*```[^\n]*$/gm, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return stripped.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => held[Number(index)]);
}

function getAssistantAnswerPreview(message: AgentMessage | Partial<AgentMessage>): string {
  if (message.role !== "assistant") return "";
  const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
  const markdown = answerBlocks
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
  return markdown ? previewText(markdown) : "";
}

/** A turn that opens where its first shown reply is: one a hidden message opened, or one whose
 *  opening message is on the page above the messages on show. */
function opensAtItsReply(turn: TurnInfo): boolean {
  return turn.userMessage === null || isHiddenCustomMessage(turn.userMessage);
}

/**
 * The turns in the messages on show, one per tick, in the chat's order: an anchor opens one,
 * and the replies after it, up to the next anchor, are its own. ChatWindow gives a scroll ref to
 * each shown anchor and each reply (`hasTurnRef`), in this order: `elements`. A turn's place in
 * the list is its anchor's top, less the list's top, plus the list's scroll.
 *
 * The replies above the page's first anchor belong to a turn the page above opened — the chat
 * shows them as its leading segment — and make the first turn, with `userMessage` null, when the
 * server counts turns above the page (`turnsBefore`, #791): that turn is one of them. With the
 * whole branch on show there is no page above to open such a turn, and the replies before the
 * first anchor are skipped.
 */
export function measureTurns(options: {
  messages: readonly (AgentMessage | Partial<AgentMessage>)[];
  turnAnchors: readonly boolean[];
  turnsBefore: number;
  elements: readonly (HTMLDivElement | null)[];
  containerTop: number;
  scrollTop: number;
}): TurnInfo[] {
  const { messages, turnAnchors, turnsBefore, elements, containerTop, scrollTop } = options;
  const topInList = (element: HTMLDivElement) => element.getBoundingClientRect().top - containerTop + scrollTop;
  const turns: TurnInfo[] = [];
  let refIndex = 0;
  let currentTurn: TurnInfo | null = null;
  for (const [messageIdx, message] of messages.entries()) {
    // The streaming reply, past `messages`, is never an anchor.
    const isAnchor = turnAnchors[messageIdx] === true;
    if (!isAnchor && message.role !== "assistant") continue;
    // A hidden anchor renders nothing and has no ref.
    let element: HTMLDivElement | null = null;
    if (hasTurnRef(message, isAnchor)) {
      element = elements[refIndex] ?? null;
      refIndex += 1;
    }

    if (isAnchor) {
      currentTurn = {
        userMessage: message as UserMessage | CustomMessage,
        assistantPreviews: [],
        scrollTop: element ? topInList(element) : null,
        toolCount: 0,
      };
      turns.push(currentTurn);
      continue;
    }

    if (!currentTurn) {
      if (turnsBefore === 0) continue;
      currentTurn = { userMessage: null, assistantPreviews: [], scrollTop: element ? topInList(element) : null, toolCount: 0 };
      turns.push(currentTurn);
    }
    if (currentTurn.scrollTop === null && element && opensAtItsReply(currentTurn)) {
      currentTurn.scrollTop = topInList(element);
    }
    currentTurn.toolCount += countToolCalls(message);
    const text = getAssistantAnswerPreview(message);
    if (text) currentTurn.assistantPreviews.push({ text, element });
  }
  return turns;
}

/**
 * The turns above the first tick, as its card counts them: a turn from the page above is one
 * of the server's `turnsBefore`, so above it there is one turn fewer — never below zero.
 */
export function turnsAbove(first: TurnInfo | undefined, turnsBefore: number): number {
  return first?.userMessage === null ? Math.max(0, turnsBefore - 1) : turnsBefore;
}

function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({ targetTurn: turn, index }));
}

function layoutTicks(count: number, railHeight: number): TickLayout {
  if (count <= 0 || railHeight <= 0) return { top: 0, pitch: TICK_PITCH };
  const natural = (count - 1) * TICK_PITCH + TICK_HEIGHT;
  if (natural <= railHeight) return { top: (railHeight - natural) / 2, pitch: TICK_PITCH };
  return { top: 0, pitch: (railHeight - TICK_HEIGHT) / (count - 1) };
}

/** The ticks next to the one under the pointer lengthen and darken with
 *  their distance from it (measured off ZCode's rail: 8, 15, 21, 24px). */
function tickWidth(distance: number): number {
  if (distance === 0) return 24;
  if (distance === 1) return 21;
  if (distance === 2) return 15;
  return 8;
}

export const ChatMinimap = memo(function ChatMinimap({
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  turnAnchors,
}: Props) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [allNodes, setAllNodes] = useState<NodeInfo[]>([]);
  const [railHeight, setRailHeight] = useState(0);
  const [hovered, setHovered] = useState(false);
  /** The pointer's y inside the rail, null once it left. */
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [cardTop, setCardTop] = useState(0);
  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardHeightRef = useRef(0);
  const allNodesRef = useRef<NodeInfo[]>([]);
  const layoutRef = useRef<TickLayout>({ top: 0, pitch: TICK_PITCH });
  const previewHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingNavigationRef = useRef<{
    nodeIndex: number;
    target: "user" | "assistant";
    assistantIndex?: number;
  } | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;
  const turnsBeforeRef = useRef(turnsBefore);
  turnsBeforeRef.current = turnsBefore;

  const layout = layoutTicks(allNodes.length, railHeight);
  layoutRef.current = layout;

  const syncSize = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
    const nextHeight = containerRef.current?.clientHeight ?? 0;
    setRailHeight((prev) => (prev === nextHeight ? prev : nextHeight));
  }, [scrollContainer]);

  // A jump is measured against the layout of one moment, but that page keeps
  // growing for a while after it: history revealed for a target above the page,
  // thinking and tool output read on demand. Every block that grows above the
  // anchor slides it off the offset it was measured at, so a jump holds its
  // anchor across that window and re-reads where the anchor sits now — and lets
  // go once the list has moved somewhere else on its own.
  const anchorTop = useCallback((element: HTMLDivElement | null | undefined) => () => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl || !element?.isConnected) return null;
    return element.getBoundingClientRect().top
      - scrollEl.getBoundingClientRect().top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * JUMP_ANCHOR_OFFSET;
  }, [scrollContainer]);

  const jumpTo = useCallback((read: () => number | null) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const first = read();
    if (first === null) return;
    let last = Math.max(0, first);
    scrollEl.scrollTo({ top: last, behavior: "smooth" });
    for (const after of JUMP_FOLLOW_UP_AT) {
      setTimeout(() => {
        const el = scrollContainer.current;
        if (!el || Math.abs(el.scrollTop - last) > JUMP_FOLLOW_TOLERANCE) return;
        const next = read();
        if (next === null) return;
        const top = Math.max(0, next);
        if (Math.abs(top - last) <= 1) return;
        last = top;
        el.scrollTo({ top: last, behavior: "smooth" });
      }, after);
    }
  }, [scrollContainer]);

  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      const scrollEl = scrollContainer.current;
      if (!scrollEl) return;

      const containerTop = scrollEl.getBoundingClientRect().top;
      const streamingMessage = getStreamingMessage();
      const turns = measureTurns({
        messages: streamingMessage ? [...messagesRef.current, streamingMessage] : messagesRef.current,
        turnAnchors: turnAnchorsRef.current,
        turnsBefore: turnsBeforeRef.current,
        elements: messageRefs.current ?? [],
        containerTop,
        scrollTop: scrollEl.scrollTop,
      });

      const nextNodes = createTurnNodes(turns);
      allNodesRef.current = nextNodes;
      setAllNodes(nextNodes);

      const pendingNavigation = pendingNavigationRef.current;
      const pendingNode = pendingNavigation
        ? nextNodes[pendingNavigation.nodeIndex]
        : null;
      if (pendingNavigation && pendingNode) {
        const assistant = pendingNavigation.assistantIndex === undefined
          ? null
          : pendingNode.targetTurn.assistantPreviews[pendingNavigation.assistantIndex];
        let targetTop: number | null = pendingNode.targetTurn.scrollTop;
        if (pendingNavigation.target === "assistant") {
          if (assistant?.element) {
            pendingNavigationRef.current = null;
            jumpTo(anchorTop(assistant.element));
            return;
          }
          const assistantRect = assistant?.element?.getBoundingClientRect();
          targetTop = assistantRect
            ? assistantRect.top - containerTop + scrollEl.scrollTop
            : null;
        }
        if (targetTop === null) return;
        pendingNavigationRef.current = null;
        const targetOffset = scrollEl.clientHeight * JUMP_ANCHOR_OFFSET;
        scrollEl.scrollTo({ top: Math.max(0, targetTop - targetOffset), behavior: "smooth" });
      }
    }, 150);
  }, [anchorTop, getStreamingMessage, jumpTo, messageRefs, scrollContainer]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    // The ticks keep their place while the chat scrolls; only whether it
    // scrolls at all (so the rail shows) can change.
    el.addEventListener("scroll", syncSize, { passive: true });
    return () => el.removeEventListener("scroll", syncSize);
  }, [scrollContainer, syncSize]);

  // The rail floats over the list and sits outside it, over ancestors that clip
  // without scrolling, so a wheel over it would scroll nothing: the list scrolls
  // instead, as a strip's does (hooks/useHorizontalStrip.ts). React's onWheel is
  // passive, so the listener is the browser's own.
  useEffect(() => {
    const rail = containerRef.current;
    const list = scrollContainer.current;
    if (!visible || !rail || !list) return;
    const onWheel = (event: WheelEvent) => {
      // A pinch on a trackpad is the browser's zoom.
      if (event.ctrlKey) return;
      event.preventDefault();
      list.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientHeight : 1);
    };
    rail.addEventListener("wheel", onWheel, { passive: false });
    return () => rail.removeEventListener("wheel", onWheel);
  }, [visible, scrollContainer]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      syncSize();
    };
    const ro = new ResizeObserver(syncLayout);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    syncLayout();
    return () => {
      ro.disconnect();
      if (measureThrottleRef.current) {
        clearTimeout(measureThrottleRef.current);
        measureThrottleRef.current = null;
      }
    };
  }, [measureNodes, scrollContainer, syncSize]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      measureNodes();
      syncSize();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, turnAnchors, measureNodes, syncSize]);

  const scrollToNode = useCallback((node: NodeInfo, behavior: ScrollBehavior) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    if (node.targetTurn.scrollTop === null) {
      pendingNavigationRef.current = { nodeIndex: node.index, target: "user" };
      onRevealHistory();
      return;
    }
    const targetTop = Math.max(
      0,
      node.targetTurn.scrollTop - scrollEl.clientHeight * JUMP_ANCHOR_OFFSET,
    );
    scrollEl.scrollTo({ top: targetTop, behavior });
  }, [onRevealHistory, scrollContainer]);

  const scrollToAssistant = useCallback((node: NodeInfo, assistantIndex: number) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const assistantElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!assistantElement) {
      pendingNavigationRef.current = {
        nodeIndex: node.index,
        target: "assistant",
        assistantIndex,
      };
      onRevealHistory();
      return;
    }
    jumpTo(anchorTop(assistantElement));
  }, [anchorTop, jumpTo, onRevealHistory, scrollContainer]);

  /** The tick under a y inside the rail; beyond the ticks, the first or last. */
  const findNearestNode = useCallback((y: number): NodeInfo | null => {
    const count = allNodesRef.current.length;
    if (count === 0) return null;
    const { top, pitch } = layoutRef.current;
    const rawIndex = pitch > 0 ? Math.round((y - top - TICK_HEIGHT / 2) / pitch) : 0;
    return allNodesRef.current[Math.max(0, Math.min(count - 1, rawIndex))];
  }, []);

  const clampCardTop = useCallback((node: NodeInfo, cardHeight: number) => {
    const { top, pitch } = layoutRef.current;
    const rail = containerRef.current?.clientHeight ?? 0;
    const tickTop = top + node.index * pitch;
    return Math.max(0, Math.min(tickTop - CARD_TICK_OFFSET, rail - cardHeight));
  }, []);

  const updatePointer = useCallback((clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const y = clientY - rect.top;
    setPointerY(y);
    const node = findNearestNode(y);
    if (node) setCardTop(clampCardTop(node, cardHeightRef.current));
  }, [clampCardTop, findNearestNode]);

  const cancelPreviewHide = useCallback(() => {
    if (!previewHideTimerRef.current) return;
    clearTimeout(previewHideTimerRef.current);
    previewHideTimerRef.current = null;
  }, []);

  const showPreview = useCallback(() => {
    cancelPreviewHide();
    setHovered(true);
  }, [cancelPreviewHide]);

  const schedulePreviewHide = useCallback(() => {
    cancelPreviewHide();
    previewHideTimerRef.current = setTimeout(() => {
      previewHideTimerRef.current = null;
      setHovered(false);
      setPointerY(null);
    }, PREVIEW_HIDE_DELAY);
  }, [cancelPreviewHide]);

  useEffect(() => () => cancelPreviewHide(), [cancelPreviewHide]);

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!visible) return;

    draggingRef.current = true;
    showPreview();
    const rect = event.currentTarget.getBoundingClientRect();
    const jumpToPointer = (clientY: number, behavior: ScrollBehavior) => {
      const node = findNearestNode(clientY - rect.top);
      if (node) scrollToNode(node, behavior);
    };

    updatePointer(event.clientY);
    jumpToPointer(event.clientY, "smooth");
    const onMove = (moveEvent: MouseEvent) => {
      if (!draggingRef.current) return;
      updatePointer(moveEvent.clientY);
      jumpToPointer(moveEvent.clientY, "auto");
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [findNearestNode, scrollToNode, showPreview, updatePointer, visible]);

  const nearestNode = hovered && pointerY !== null ? findNearestNode(pointerY) : null;
  const nearestIndex = nearestNode?.index ?? null;

  // The rail mounts with `visible`, so the reading that showed it had no rail
  // to measure: read again once it is in the DOM.
  useLayoutEffect(() => {
    if (visible) syncSize();
  }, [visible, syncSize]);

  // The card hangs on its tick but stays inside the rail: re-clamp when its
  // content (so its height) changes, whether another turn came under the
  // pointer or the same turn's reply grew since the last measure.
  useLayoutEffect(() => {
    if (!hovered || !nearestNode) return;
    const cardHeight = cardRef.current?.offsetHeight ?? 0;
    cardHeightRef.current = cardHeight;
    setCardTop(clampCardTop(nearestNode, cardHeight));
  }, [hovered, nearestNode, clampCardTop, railHeight]);

  if (!visible) return null;

  const { top: stripTop, pitch } = layout;
  // The first tick's card counts the turns above it; a turn from the page above (no prompt) is
  // one of the server's turnsBefore, so above it there is one fewer — none left, when only its
  // own start is still to load.
  const earlier = turnsAbove(allNodes[0]?.targetTurn, turnsBefore);

  return (
    <div
      ref={containerRef}
      className={styles.rail}
      style={{ width: MINIMAP_RAIL_WIDTH }}
      onMouseDown={handleMouseDown}
      onMouseEnter={showPreview}
      onMouseLeave={schedulePreviewHide}
      onMouseMove={(event) => updatePointer(event.clientY)}
    >
      {turnsBefore > 0 && allNodes.length > 0 && (
        <div data-minimap-earlier="" className={styles.earlier} style={{ top: stripTop - 13 }} />
      )}

      {allNodes.map((node) => {
        const distance = nearestIndex === null ? Infinity : Math.abs(node.index - nearestIndex);
        const tickClass = distance === 0
          ? styles.tickActive
          : distance === 1
            ? styles.tickNear
            : distance === 2
              ? styles.tickNext
              : "";
        return (
          <div
            key={node.index}
            data-minimap-node-index={node.index}
            className={styles.cell}
            style={{ top: stripTop + node.index * pitch - (pitch - TICK_HEIGHT) / 2, height: pitch }}
          >
            <span
              className={tickClass ? `${styles.tick} ${tickClass}` : styles.tick}
              style={{ width: tickWidth(distance) }}
            />
          </div>
        );
      })}

      {nearestNode && (
        <div
          ref={cardRef}
          className={styles.card}
          data-minimap-preview-box=""
          style={{ top: cardTop }}
          title={nearestNode.targetTurn.toolCount > 0
            ? t("chatMinimap.toolCalls", { count: nearestNode.targetTurn.toolCount })
            : undefined}
          onMouseEnter={showPreview}
          onMouseDown={(event) => event.stopPropagation()}
          onMouseMove={(event) => event.stopPropagation()}
        >
          {turnsBefore > 0 && nearestNode.index === 0 && (
            <button
              type="button"
              className={styles.earlierRow}
              data-minimap-preview-earlier=""
              // The chat's top sentinel pages the older history in.
              onClick={() => scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" })}
            >
              {earlier > 0 ? t("chatMinimap.earlierTurns", { count: earlier }) : t("chatMinimap.unloadedTurnStart")}
            </button>
          )}
          <button
            type="button"
            className={styles.title}
            data-minimap-preview-user={nearestNode.index}
            onClick={() => scrollToNode(nearestNode, "smooth")}
          >
            <span className={styles.titleText}>
              {nearestNode.targetTurn.userMessage === null
                ? t("chatMinimap.unloadedTurn")
                : isHiddenCustomMessage(nearestNode.targetTurn.userMessage)
                  ? t("chatMinimap.extensionTurn", { type: (nearestNode.targetTurn.userMessage as CustomMessage).customType })
                  : getUserPreview(nearestNode.targetTurn.userMessage)}
            </span>
          </button>
          {(() => {
            // The turn's last reply is its answer; earlier ones read as process.
            const lastIndex = nearestNode.targetTurn.assistantPreviews.length - 1;
            const answer = nearestNode.targetTurn.assistantPreviews[lastIndex];
            return answer ? (
              <button
                type="button"
                className={styles.body}
                data-minimap-preview-assistant={`${nearestNode.index}-${lastIndex}`}
                title={t("chatMinimap.locateAssistant")}
                onClick={() => scrollToAssistant(nearestNode, lastIndex)}
              >
                <span className={styles.bodyText}>{answer.text}</span>
              </button>
            ) : (
              <div className={styles.body} data-minimap-preview-empty="">
                <span className={styles.bodyText}>{t("chatMinimap.noAssistantText")}</span>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
});

// Hook to create a stable array of refs for messages
export function useMessageRefs(count: number): RefObject<(HTMLDivElement | null)[]> {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  refs.current = Array(count).fill(null).map((_, i) => refs.current[i] ?? null);
  return refs;
}
