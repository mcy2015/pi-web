"use client";

import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo, type RefObject } from "react";
import ReactMarkdown, { type Options as ReactMarkdownOptions } from "react-markdown";
import { markdownRemarkPlugins, normalizeDisplayMath, rehypeMath } from "@/lib/markdown";
import { outlineBlocks } from "@/lib/markdown-blocks";
import { hasTurnRef, isHiddenCustomMessage, splitFinalAssistantBlocks } from "@/lib/message-display";
import type { AgentMessage, AssistantMessage, CustomMessage, TextContent, UserMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { type NodeInfo } from "@/hooks/useTurnNavigation";
import { useLazyMarkdownPlugins } from "@/hooks/useLazyMarkdownPlugins";
import styles from "./ChatMinimap.module.css";
import { EntryLabelIcon } from "./EntryLabel";

interface Props {
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured: it never re-renders the minimap. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: the card counts them (#791). Replies on show above the page's first anchor belong to a turn that is one of them. */
  turnsBefore: number;
  /** ChatWindow's getTurnAnchors() over `messages`: the minimap groups as it renders. */
  turnAnchors: readonly boolean[];
  /** Each message's entry labels, index for index with `messages`. */
  messageLabels?: readonly (readonly string[] | undefined)[];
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
  /** pi's entry labels on this turn's messages, in order (upstream #2207). */
  labels: string[];
}

/** A tick: one measured turn at its index in the rail. (Not upstream's NodeInfo of useTurnNavigation:
 *  the rail reads the turn's plain text, the shared list below reads markdown.) */
interface TickNode {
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
  /** Each message's entry labels, index for index with `messages` (upstream #2207). */
  messageLabels?: readonly (readonly string[] | undefined)[];
}): TurnInfo[] {
  const { messages, turnAnchors, turnsBefore, elements, containerTop, scrollTop, messageLabels } = options;
  const topInList = (element: HTMLDivElement) => element.getBoundingClientRect().top - containerTop + scrollTop;
  const turns: TurnInfo[] = [];
  let refIndex = 0;
  let currentTurn: TurnInfo | null = null;
  for (const [messageIdx, message] of messages.entries()) {
    // The streaming reply, past `messages`, is never an anchor.
    const isAnchor = turnAnchors[messageIdx] === true;
    const labels = messageLabels?.[messageIdx];
    if (!isAnchor && message.role !== "assistant") {
      // Neither a turn nor a reply (a tool result, a shell command): its labels count in its turn.
      if (labels) currentTurn?.labels.push(...labels);
      continue;
    }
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
        labels: labels ? [...labels] : [],
      };
      turns.push(currentTurn);
      continue;
    }

    if (!currentTurn) {
      if (turnsBefore === 0) continue;
      currentTurn = { userMessage: null, assistantPreviews: [], scrollTop: element ? topInList(element) : null, toolCount: 0, labels: [] };
      turns.push(currentTurn);
    }
    if (labels) currentTurn.labels.push(...labels);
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

function createTurnNodes(turns: TurnInfo[]): TickNode[] {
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

// ---- The shared turn list (upstream #2115) ------------------------------------------
// MobileMinimap, the phone's full-screen turn navigator, renders ChatMinimapTurnsList
// through useTurnNavigation's nodes; it lives here as upstream keeps it, so the import
// stays "./ChatMinimap". The desktop rail below (the fork's ruler) measures its own turns
// (measureTurns) and does not use this list.

interface OutlineActions {
  onHeadingClick?: (headingIndex: number) => void;
  onAnswerClick?: () => void;
}

// A turn's DOM targets can change on remeasurement without changing its text.
// Only the jump buttons need the latest handlers, not the Markdown parser.
const OutlineActionsContext = createContext<OutlineActions>({});

function PreviewParagraph({ children }: { children?: React.ReactNode }) {
  const { onAnswerClick } = useContext(OutlineActionsContext);
  return <button type="button" className={styles.paragraph} dir="auto" onClick={onAnswerClick}>{children}</button>;
}

function PreviewHeading({
  level,
  children,
  headingIndex,
  className,
}: {
  level: 1 | 2 | 3;
  children: React.ReactNode;
  headingIndex: number | null;
  className: string;
}) {
  const { onHeadingClick } = useContext(OutlineActionsContext);
  return (
    <button
      type="button"
      className={className}
      dir="auto"
      data-level={level}
      data-preview-heading-index={headingIndex ?? undefined}
      disabled={headingIndex === null || !onHeadingClick}
      onClick={(event) => {
        event.stopPropagation();
        if (headingIndex !== null) onHeadingClick?.(headingIndex);
      }}
    >
      {children}
    </button>
  );
}

interface PreviewAstNode {
  type?: string;
  depth?: number;
  value?: string;
  children?: PreviewAstNode[];
  data?: {
    hProperties?: Record<string, unknown>;
  };
}

/**
 * Each Markdown heading's place among the h1-h3 the transcript renders, which is
 * what a jump counts (`useTurnNavigation()`). Headings the outline leaves out
 * count too: one in a quote or a list, and a raw `<h2>`.
 */
function renderedHeadingIndexes(nodes: readonly PreviewAstNode[]): Map<PreviewAstNode, number> {
  const indexes = new Map<PreviewAstNode, number>();
  let next = 0;
  const visit = (node: PreviewAstNode) => {
    // A footnote's text renders at the reply's end.
    if (node.type === "footnoteDefinition") return;
    if (node.type === "heading" && typeof node.depth === "number" && node.depth <= 3) indexes.set(node, next++);
    else if (node.type === "html") next += node.value?.replace(/<!--[\s\S]*?-->/g, "").match(/<h[1-3](?=[\s/>])/gi)?.length ?? 0;
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return indexes;
}

function remarkPreviewOutline() {
  return (tree: { children?: PreviewAstNode[] }) => {
    if (!Array.isArray(tree.children)) return;
    const indexes = renderedHeadingIndexes(tree.children);
    const headings = tree.children.filter((node) => (
      node.type === "heading" && typeof node.depth === "number" && node.depth <= 3
    ));
    if (headings.length > 0) {
      headings.forEach((node) => {
        node.data = {
          ...node.data,
          hProperties: {
            ...node.data?.hProperties,
            "data-preview-heading-index": indexes.get(node),
          },
        };
      });
      tree.children = headings;
      return;
    }
    const firstParagraph = tree.children.find((node) => node.type === "paragraph");
    tree.children = firstParagraph ? [firstParagraph] : [];
  };
}

const previewRemarkPlugins = [
  ...(markdownRemarkPlugins ?? []),
  remarkPreviewOutline,
];
const previewRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeMath,
];

function getPreviewHeadingIndex(node: unknown): number | null {
  const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
  const value = properties?.dataPreviewHeadingIndex ?? properties?.["data-preview-heading-index"];
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

export const AssistantOutline = memo(function AssistantOutline({
  markdown,
  onHeadingClick,
  onAnswerClick,
}: OutlineActions & { markdown: string }) {
  const actions = useMemo(() => ({ onHeadingClick, onAnswerClick }), [onHeadingClick, onAnswerClick]);
  return (
    <OutlineActionsContext.Provider value={actions}>
      <OutlineMarkdown markdown={markdown} />
    </OutlineActionsContext.Provider>
  );
});

const OutlineMarkdown = memo(function OutlineMarkdown({ markdown }: { markdown: string }) {
  const outlineMarkdown = useMemo(() => outlineBlocks(normalizeDisplayMath(markdown)), [markdown]);
  const rehypePlugins = useLazyMarkdownPlugins(previewRehypePlugins);
  if (!markdown) return null;
  return (
    <div className={styles.outline}>
      <ReactMarkdown
        remarkPlugins={previewRemarkPlugins}
        rehypePlugins={rehypePlugins}
        components={{
          h1: ({ children, node }) => <PreviewHeading className={styles.heading} level={1} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h2: ({ children, node }) => <PreviewHeading className={styles.heading} level={2} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h3: ({ children, node }) => <PreviewHeading className={styles.heading} level={3} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h4: () => null,
          h5: () => null,
          h6: () => null,
          p: PreviewParagraph,
          blockquote: () => null,
          ul: () => null,
          ol: () => null,
          pre: () => null,
          table: () => null,
          hr: () => null,
          a: ({ children }) => <>{children}</>,
          code: ({ children }) => <>{children}</>,
        }}
      >
        {outlineMarkdown}
      </ReactMarkdown>
    </div>
  );
});

interface ChatMinimapTurnsListProps {
  nodes: readonly NodeInfo[];
  turnsBefore: number;
  activeIndex: number | null;
  touch?: boolean;
  emptyLabel?: string;
  onEarlier: () => void;
  onSelectTurn: (node: NodeInfo) => void;
  onSelectAssistant: (node: NodeInfo, assistantIndex: number) => void;
  onSelectHeading: (node: NodeInfo, assistantIndex: number, headingIndex: number) => void;
}

export const ChatMinimapTurnsList = memo(function ChatMinimapTurnsList({
  nodes,
  turnsBefore,
  activeIndex,
  touch = false,
  emptyLabel,
  onEarlier,
  onSelectTurn,
  onSelectAssistant,
  onSelectHeading,
}: ChatMinimapTurnsListProps) {
  const { t } = useI18n();
  const preview = !touch;
  return (
    <div className={styles.list} data-touch={touch ? "true" : undefined}>
      {turnsBefore > 0 && (
        <button
          type="button"
          className={styles.earlier}
          data-minimap-preview-earlier={preview ? "" : undefined}
          data-turn-earlier={touch ? "" : undefined}
          onClick={onEarlier}
        >
          {t("chatMinimap.earlierTurns", { count: turnsBefore })}
        </button>
      )}
      {nodes.length === 0 && turnsBefore === 0 && emptyLabel ? (
        <div className={styles.empty}>{emptyLabel}</div>
      ) : nodes.map((node) => {
        const isActive = activeIndex === node.index;
        const hidden = isHiddenCustomMessage(node.targetTurn.userMessage);
        return (
          <div
            key={node.index}
            className={styles.turn}
            data-turn-index={node.index}
            data-minimap-preview-index={preview ? node.index : undefined}
            data-located={preview && isActive ? "true" : undefined}
            data-turn-active={touch && isActive ? "" : undefined}
          >
            <span className={styles.number}>
              <span aria-hidden="true">
                {String(turnsBefore + node.index + 1).padStart(2, "0")}
              </span>
              {node.targetTurn.toolCount > 0 && (
                <span
                  className={styles.toolBadge}
                  role="img"
                  title={t("chatMinimap.toolCalls", { count: node.targetTurn.toolCount })}
                  aria-label={t("chatMinimap.toolCalls", { count: node.targetTurn.toolCount })}
                >
                  {node.targetTurn.toolCount > 99 ? "99+" : node.targetTurn.toolCount}
                </span>
              )}
            </span>
            <div className={styles.content}>
              <button
                type="button"
                className={styles.user}
                data-minimap-preview-user={preview ? node.index : undefined}
                aria-current={touch && isActive ? "location" : undefined}
                onClick={() => onSelectTurn(node)}
              >
                <span className={styles.userText}>
                  {hidden
                    ? t("chatMinimap.extensionTurn", {
                      type: (node.targetTurn.userMessage as CustomMessage).customType,
                    })
                    : getUserPreview(node.targetTurn.userMessage)}
                </span>
              </button>
              {node.targetTurn.labels.map((label, labelIndex) => (
                <div key={labelIndex} className={styles.label} data-turn-label="" title={t("chat.entryLabel", { label })}>
                  <EntryLabelIcon size={10} />
                  <span dir="auto">{label}</span>
                </div>
              ))}
              {node.targetTurn.assistantPreviews.map((assistant, assistantIndex) => (
                <div
                  key={assistantIndex}
                  className={styles.assistant}
                  data-turn-assistant={touch ? `${node.index}-${assistantIndex}` : undefined}
                >
                  <button
                    type="button"
                    className={styles.assistantJump}
                    data-minimap-preview-assistant={preview ? `${node.index}-${assistantIndex}` : undefined}
                    onClick={() => onSelectAssistant(node, assistantIndex)}
                    aria-label={t("chatMinimap.locateAssistant")}
                    title={t("chatMinimap.locateAssistant")}
                  >
                    A
                  </button>
                  <AssistantOutline
                    markdown={assistant.markdown}
                    onAnswerClick={() => onSelectAssistant(node, assistantIndex)}
                    onHeadingClick={(headingIndex) => (
                      onSelectHeading(node, assistantIndex, headingIndex)
                    )}
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
});

/**
 * Whether the minimap has anything to list: a loaded turn, or turns above the
 * loaded page. A page that starts inside a long turn has only the latter (#2157).
 */
export function minimapHasRows(loadedTurns: number, turnsBefore: number): boolean {
  return loadedTurns > 0 || turnsBefore > 0;
}

export const ChatMinimap = memo(function ChatMinimap({
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  turnAnchors,
  messageLabels,
}: Props) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [allNodes, setAllNodes] = useState<TickNode[]>([]);
  const [railHeight, setRailHeight] = useState(0);
  const [hovered, setHovered] = useState(false);
  /** The pointer's y inside the rail, null once it left. */
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [cardTop, setCardTop] = useState(0);
  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardHeightRef = useRef(0);
  const allNodesRef = useRef<TickNode[]>([]);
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
  const messageLabelsRef = useRef(messageLabels);
  messageLabelsRef.current = messageLabels;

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
        messageLabels: messageLabelsRef.current,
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
  }, [messages.length, turnAnchors, messageLabels, measureNodes, syncSize]);

  const scrollToNode = useCallback((node: TickNode, behavior: ScrollBehavior) => {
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

  const scrollToAssistant = useCallback((node: TickNode, assistantIndex: number) => {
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
  const findNearestNode = useCallback((y: number): TickNode | null => {
    const count = allNodesRef.current.length;
    if (count === 0) return null;
    const { top, pitch } = layoutRef.current;
    const rawIndex = pitch > 0 ? Math.round((y - top - TICK_HEIGHT / 2) / pitch) : 0;
    return allNodesRef.current[Math.max(0, Math.min(count - 1, rawIndex))];
  }, []);

  const clampCardTop = useCallback((node: TickNode, cardHeight: number) => {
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

    // With no loaded turn, the rail's only target is the earlier turns (#2157).
    if (allNodesRef.current.length === 0) {
      if (turnsBeforeRef.current > 0) scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" });
      draggingRef.current = false;
      return;
    }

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
  }, [findNearestNode, scrollContainer, scrollToNode, showPreview, updatePointer, visible]);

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
        <div data-minimap-earlier="" className={styles.earlierTicks} style={{ top: stripTop - 13 }} />
      )}

      {allNodes.map((node) => {
        const distance = nearestIndex === null ? Infinity : Math.abs(node.index - nearestIndex);
        const labelled = node.targetTurn.labels.length > 0;
        const tickClass = labelled
          ? styles.tickLabelled
          : distance === 0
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
            data-minimap-node-labelled={labelled ? "" : undefined}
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
          {nearestNode.targetTurn.labels.map((label, labelIndex) => (
            <div key={labelIndex} className={styles.label} data-turn-label="" title={t("chat.entryLabel", { label })}>
              <EntryLabelIcon size={10} />
              <span dir="auto">{label}</span>
            </div>
          ))}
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
