"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type RefObject } from "react";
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
  /** Turns of the branch the server has not sent yet: the card counts them (#791). */
  turnsBefore: number;
  /** ChatWindow's getTurnAnchors() over `messages`: the minimap groups and reads refs as it renders. */
  turnAnchors: readonly boolean[];
}

const MAX_NODE_GAP = 50;
const MINIMAP_PADDING = 12;
const MIN_THUMB_HEIGHT = 16;
const PREVIEW_HIDE_DELAY = 250;
const NAVIGATION_ACTIVE_LOCK_MS = 1600;
/** The card opens with its first line beside the pointer, not under it. */
const CARD_POINTER_OFFSET = 10;

interface AssistantPreview {
  text: string;
  element: HTMLDivElement | null;
}

interface TurnInfo {
  userMessage: UserMessage | CustomMessage;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
}

interface NodeInfo {
  topRatio: number;
  targetTurn: TurnInfo;
  index: number;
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

function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({
    topRatio: 0,
    targetTurn: turn,
    index,
  }));
}

interface NodeLayout {
  nodes: NodeInfo[];
  gap: number;
}

/** Dots sit an even distance apart (at most MAX_NODE_GAP) rather than at
 *  their scroll positions: a turn's place in the chat is the thumb's to show. */
function layoutNodes(allNodes: NodeInfo[], minimapHeight: number): NodeLayout {
  if (allNodes.length === 0) {
    return { nodes: [], gap: MAX_NODE_GAP };
  }

  const height = Math.max(1, minimapHeight);
  const usableHeight = Math.max(0, height - 2 * MINIMAP_PADDING);
  if (allNodes.length === 1) {
    return {
      nodes: [{ ...allNodes[0], topRatio: MINIMAP_PADDING / height }],
      gap: MAX_NODE_GAP,
    };
  }

  const naturalGap = usableHeight / (allNodes.length - 1);
  const gap = Math.min(MAX_NODE_GAP, naturalGap);
  return {
    nodes: allNodes.map((node, index) => ({
      ...node,
      topRatio: (MINIMAP_PADDING + index * gap) / height,
    })),
    gap,
  };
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
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [minimapHeight, setMinimapHeight] = useState(600);
  const [hovered, setHovered] = useState(false);
  /** The pointer's y inside the rail, null once it left. */
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [thumb, setThumb] = useState({ top: 0, height: 0 });
  const [cardTop, setCardTop] = useState(0);
  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardHeightRef = useRef(0);
  const allNodesRef = useRef<NodeInfo[]>([]);
  const nodeLayoutRef = useRef<NodeLayout>({
    nodes: [],
    gap: MAX_NODE_GAP,
  });
  const previewHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeNodeLockRef = useRef<{ index: number; until: number } | null>(null);
  const pendingNavigationRef = useRef<{
    nodeIndex: number;
    target: "user" | "assistant";
    assistantIndex?: number;
  } | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;

  const nodeLayout = useMemo(
    () => layoutNodes(allNodes, minimapHeight),
    [allNodes, minimapHeight],
  );
  const { nodes: positionedNodes, gap: nodeGap } = nodeLayout;
  nodeLayoutRef.current = nodeLayout;

  const lockActiveNode = useCallback((index: number) => {
    activeNodeLockRef.current = {
      index,
      until: Date.now() + NAVIGATION_ACTIVE_LOCK_MS,
    };
    setActiveIndex(index);
  }, []);

  const syncActiveNode = useCallback((scrollEl: HTMLDivElement, nextNodes: NodeInfo[]) => {
    const activeLock = activeNodeLockRef.current;
    if (activeLock && Date.now() < activeLock.until) {
      setActiveIndex(activeLock.index);
      return;
    }
    activeNodeLockRef.current = null;

    const measuredNodes = nextNodes.filter((node) => node.targetTurn.scrollTop !== null);
    if (measuredNodes.length === 0) {
      setActiveIndex(null);
      return;
    }
    const focusTop = scrollEl.scrollTop + scrollEl.clientHeight * 0.3;
    const nextActiveNode = measuredNodes.reduce((bestNode, node) => (
      Math.abs((node.targetTurn.scrollTop ?? 0) - focusTop)
        < Math.abs((bestNode.targetTurn.scrollTop ?? 0) - focusTop)
        ? node
        : bestNode
    ), measuredNodes[0]);
    setActiveIndex(nextActiveNode.index);
  }, []);

  /** The thumb is a scrollbar's: the viewport's share of the scroll height, at
   *  the viewport's place in the scroll range. */
  const updateScroll = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const scrollable = scrollEl.scrollHeight - scrollEl.clientHeight;
    const currentNodes = allNodesRef.current;
    setVisible(scrollable > 20);
    syncActiveNode(scrollEl, currentNodes);

    const railHeight = containerRef.current?.clientHeight ?? 0;
    if (railHeight <= 0 || scrollEl.scrollHeight <= 0) return;
    const height = Math.min(railHeight, Math.max(MIN_THUMB_HEIGHT, (scrollEl.clientHeight / scrollEl.scrollHeight) * railHeight));
    const top = scrollable > 0 ? (scrollEl.scrollTop / scrollable) * (railHeight - height) : 0;
    // A scroll event that moved the thumb by a fraction of a pixel is no re-render.
    setThumb((prev) => (
      Math.abs(prev.top - top) < 0.5 && Math.abs(prev.height - height) < 0.5 ? prev : { top, height }
    ));
  }, [scrollContainer, syncActiveNode]);

  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      const scrollEl = scrollContainer.current;
      const minimapEl = containerRef.current;
      if (!scrollEl || !minimapEl) return;

      const refs = messageRefs.current;
      const containerRect = scrollEl.getBoundingClientRect();
      const turns: TurnInfo[] = [];
      let refIndex = 0;
      let currentTurn: TurnInfo | null = null;

      const streamingMessage = getStreamingMessage();
      const allMessages: (AgentMessage | Partial<AgentMessage>)[] = streamingMessage
        ? [...messagesRef.current, streamingMessage]
        : messagesRef.current;
      for (const [messageIdx, message] of allMessages.entries()) {
        // The streaming reply, past `messages`, is never an anchor.
        const isAnchor = turnAnchorsRef.current[messageIdx] === true;
        if (!isAnchor && message.role !== "assistant") continue;
        // ChatWindow's refs, in the same order: a hidden anchor renders nothing and has none.
        let element: HTMLDivElement | null = null;
        if (hasTurnRef(message, isAnchor)) {
          element = refs?.[refIndex] ?? null;
          refIndex++;
        }

        if (isAnchor) {
          currentTurn = null;
          const elementRect = element?.getBoundingClientRect();
          currentTurn = {
            userMessage: message as UserMessage | CustomMessage,
            assistantPreviews: [],
            scrollTop: elementRect
              ? elementRect.top - containerRect.top + scrollEl.scrollTop
              : null,
            toolCount: 0,
          };
          turns.push(currentTurn);
          continue;
        }

        if (!currentTurn) continue;
        // A turn a hidden message opened starts where its first reply shows.
        if (currentTurn.scrollTop === null && element && isHiddenCustomMessage(currentTurn.userMessage)) {
          currentTurn.scrollTop = element.getBoundingClientRect().top - containerRect.top + scrollEl.scrollTop;
        }
        currentTurn.toolCount += countToolCalls(message);
        const text = getAssistantAnswerPreview(message);
        if (text) {
          currentTurn.assistantPreviews.push({
            text,
            element,
          });
        }
      }

      const nextNodes = createTurnNodes(turns);
      setMinimapHeight(minimapEl.clientHeight);
      allNodesRef.current = nextNodes;
      setAllNodes(nextNodes);
      setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
      syncActiveNode(scrollEl, nextNodes);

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
          const assistantRect = assistant?.element?.getBoundingClientRect();
          targetTop = assistantRect
            ? assistantRect.top - containerRect.top + scrollEl.scrollTop
            : null;
        }
        if (targetTop === null) return;
        pendingNavigationRef.current = null;
        lockActiveNode(pendingNode.index);
        const targetOffset = scrollEl.clientHeight * 0.3;
        scrollEl.scrollTo({ top: Math.max(0, targetTop - targetOffset), behavior: "smooth" });
      }
    }, 150);
  }, [getStreamingMessage, lockActiveNode, messageRefs, scrollContainer, syncActiveNode]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    el.addEventListener("scroll", updateScroll, { passive: true });
    return () => el.removeEventListener("scroll", updateScroll);
  }, [scrollContainer, updateScroll]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      updateScroll();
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
  }, [measureNodes, scrollContainer, updateScroll]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      measureNodes();
      updateScroll();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, turnAnchors, measureNodes, updateScroll]);

  const scrollToNode = useCallback((node: NodeInfo, behavior: ScrollBehavior) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    lockActiveNode(node.index);
    if (node.targetTurn.scrollTop === null) {
      pendingNavigationRef.current = { nodeIndex: node.index, target: "user" };
      onRevealHistory();
      return;
    }
    const targetTop = Math.max(
      0,
      node.targetTurn.scrollTop - scrollEl.clientHeight * 0.3,
    );
    scrollEl.scrollTo({ top: targetTop, behavior });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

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
    const containerRect = scrollEl.getBoundingClientRect();
    const assistantRect = assistantElement.getBoundingClientRect();
    const targetTop = (
      assistantRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const findNearestNode = useCallback((ratio: number): NodeInfo | null => {
    const { nodes, gap } = nodeLayoutRef.current;
    const height = containerRef.current?.clientHeight ?? 0;
    if (nodes.length === 0 || height <= 0) return null;

    // Beyond the dots the rail still answers, with the first or last turn.
    const pointerY = Math.max(0, Math.min(height, ratio * height));
    const firstNodeY = nodes[0].topRatio * height;
    const rawIndex = gap > 0 ? Math.round((pointerY - firstNodeY) / gap) : 0;
    return nodes[Math.max(0, Math.min(nodes.length - 1, rawIndex))];
  }, []);

  const clampCardTop = useCallback((y: number, cardHeight: number) => {
    const railHeight = containerRef.current?.clientHeight ?? 0;
    return Math.max(0, Math.min(y - CARD_POINTER_OFFSET, railHeight - cardHeight));
  }, []);

  const updatePointer = useCallback((clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const y = clientY - rect.top;
    setPointerY(y);
    setCardTop(clampCardTop(y, cardHeightRef.current));
  }, [clampCardTop]);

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
    updatePointer(event.clientY);
    const rect = event.currentTarget.getBoundingClientRect();
    const jumpToPointer = (clientY: number, behavior: ScrollBehavior) => {
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const node = findNearestNode(ratio);
      if (node) {
        scrollToNode(node, behavior);
      }
    };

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

  const nearestNode = pointerY === null || minimapHeight <= 0
    ? null
    : findNearestNode(pointerY / minimapHeight);

  // The rail mounts with `visible`, so the scroll reading that showed it had no
  // rail to size the thumb against: read again once it is in the DOM.
  useLayoutEffect(() => {
    if (visible) updateScroll();
  }, [visible, updateScroll]);

  // The card follows the pointer, but stays inside the rail: re-clamp when its
  // content (so its height) changes, whether another turn came under the
  // pointer or the same turn's reply grew since the last measure.
  useLayoutEffect(() => {
    if (!hovered || !nearestNode) return;
    const cardHeight = cardRef.current?.offsetHeight ?? 0;
    cardHeightRef.current = cardHeight;
    if (pointerY !== null) setCardTop(clampCardTop(pointerY, cardHeight));
  }, [hovered, nearestNode, pointerY, clampCardTop]);

  if (!visible) return null;

  const lastNodeTop = positionedNodes.length > 0
    ? positionedNodes[positionedNodes.length - 1].topRatio * minimapHeight
    : MINIMAP_PADDING;
  const railHeight = Math.max(1, lastNodeTop - MINIMAP_PADDING);

  return (
    <div
      ref={containerRef}
      className={styles.rail}
      onMouseDown={handleMouseDown}
      onMouseEnter={showPreview}
      onMouseLeave={schedulePreviewHide}
      onMouseMove={(event) => updatePointer(event.clientY)}
    >
      {turnsBefore > 0 && <div data-minimap-earlier="" className={styles.earlier} />}
      <div className={styles.line} style={{ top: MINIMAP_PADDING, height: railHeight }} />
      <div className={styles.thumb} style={{ top: thumb.top, height: thumb.height }} />

      {positionedNodes.map((node) => {
        const isNearest = hovered && nearestNode?.index === node.index;
        const isActive = activeIndex === node.index;

        return (
          <div
            key={node.index}
            data-minimap-node-index={node.index}
            data-minimap-node-active={isActive ? "" : undefined}
            className={styles.node}
            style={{
              top: `${node.topRatio * 100}%`,
              height: Math.max(1, nodeGap),
            }}
          >
            <span
              className={[
                styles.dot,
                isActive ? styles.dotActive : "",
                isNearest ? styles.dotNearest : "",
              ].filter(Boolean).join(" ")}
            />
          </div>
        );
      })}

      {hovered && nearestNode && (
        <div
          ref={cardRef}
          className={styles.card}
          data-minimap-preview-box=""
          style={{ top: cardTop }}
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
              {t("chatMinimap.earlierTurns", { count: turnsBefore })}
            </button>
          )}
          <button
            type="button"
            className={styles.user}
            data-minimap-preview-user={nearestNode.index}
            onClick={() => scrollToNode(nearestNode, "smooth")}
          >
            <span className={styles.userText}>
              {isHiddenCustomMessage(nearestNode.targetTurn.userMessage)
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
                className={styles.assistant}
                data-minimap-preview-assistant={`${nearestNode.index}-${lastIndex}`}
                title={t("chatMinimap.locateAssistant")}
                onClick={() => scrollToAssistant(nearestNode, lastIndex)}
              >
                <span className={styles.assistantText}>{answer.text}</span>
              </button>
            ) : (
              <div className={styles.empty} data-minimap-preview-empty="">
                {t("chatMinimap.noAssistantText")}
              </div>
            );
          })()}
          {nearestNode.targetTurn.toolCount > 0 && (
            <div className={styles.tools}>
              {t("chatMinimap.toolCalls", { count: nearestNode.targetTurn.toolCount })}
            </div>
          )}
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
