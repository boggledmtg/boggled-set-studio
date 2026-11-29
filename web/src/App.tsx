import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  Client,
  draftFromCard,
  draftFromSet,
  isSupported,
  readEvents,
  sameCardAppearance,
  sameDraft,
  type CardDocument,
  type CardListEntry,
  type Draft,
  type RecentSet,
  type SetDocument,
  type SetDraft,
} from "./api";
import { TerminalSession } from "./terminal";
import { cardColumns, changeGrid, initialGrid, matchingCards, visibleColumns } from "./card-columns";
import { layouts } from "./layouts";
import { Workspace, WorkspaceBar, textEntryTarget, type Pane, type WorkspaceId } from "./workspace";
import { setTheme, useTheme } from "./theme";
import { cardListShortcut, shortcutLabel, type CardListCommand } from "./shortcuts";
import { cardSelectionCounts } from "./row-selection";
import { iconBase64, type SetIcons, type SetRarity } from "./set-icons";
import { Welcome } from "./welcome";
import { ImportError, ImportPicker } from "./import-picker";
import { defaultTextFields, definitionsFromStudio, isTextDraftKey, preserveDraft, textPatch, type TextFields, type TextScope } from "./text-fields";

type MenuName = "file" | "edit" | "help";
type DialogName = "new" | "open" | "import" | "export" | "art" | "help" | "card";
type Tone = "info" | "error";
type CardPicture = { image: Blob; name: string; draft: Draft };

const EMPTY_DRAFT: Draft = {
  name: "",
  manaCost: "",
  type: "",
  text: "",
  flavorText: "",
  power: "",
  toughness: "",
  rarity: "common",
  number: "",
  artist: "",
  layout: "normal",
  loyalty: "",
  defense: "",
  colorIndicator: "",
  colors: "",
  template: "",
  frameEffect: "",
  rulesData: "",
};

const EMPTY_SET: SetDraft = { name: "", code: "", designBrief: "" };

function studioTitle(set: SetDraft): string {
  return set.name ? `Boggled Set Studio - ${set.name} (${set.code})` : "Boggled Set Studio";
}

function taskbarTitle(set: SetDraft): string {
  return set.name ? `${set.name} (${set.code})` : "Boggled Set Studio";
}
const INITIAL_OPEN_PANES: Record<Pane, boolean> = {
  preview: true,
  fields: true,
  cards: true,
  setInfo: true,
  keywords: true,
  statistics: true,
  terminal: false,
};

async function decodePicture(blob: Blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "The request failed";
}

async function windowControl(action: "minimize" | "toggleMaximize" | "close") {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const current = getCurrentWindow();
  if (action === "minimize") await current.minimize();
  else if (action === "toggleMaximize") await current.toggleMaximize();
  else await current.close();
}

async function nativePick(command: "pick_folder" | "pick_file" | "save_file"): Promise<string | null> {
  if (!("__TAURI_INTERNALS__" in window)) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  const args = command === "save_file" ? { suggested: "set.json" } : {};
  return invoke<string | null>(command, args);
}

function WindowIcon({ kind }: { kind: "minimize" | "maximize" | "close" }) {
  if (kind === "minimize") {
    return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 8h11" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>;
  }
  if (kind === "maximize") {
    return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>;
  }
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" strokeWidth="1.6" />
  </svg>;
}

function ThemeToggle() {
  const dark = useTheme() === "dark";
  return <button type="button" className="theme-toggle" aria-pressed={dark} aria-label="Dark mode" title="Dark mode"
    onClick={() => setTheme(dark ? "light" : "dark")}>
    <img src={dark ? "/theme-night.png" : "/theme-day.png"} alt="" />
  </button>;
}

export function App() {
  const shell = new URLSearchParams(location.search).get("shell") === "1";
  const [token, setToken] = useState(() => window.__BOGGLED__?.token ?? "");
  const [base] = useState(() => window.__BOGGLED__?.url ?? "");
  const [tokenInput, setTokenInput] = useState("");
  const client = useRef(new Client(token, base));
  client.current = new Client(token, base);
  const [os, setOs] = useState("unknown");
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void client.current.health(controller.signal).then(({ os }) => {
      if (!controller.signal.aborted) setOs(os);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [token, base]);

  const [setPath, setSetPath] = useState<string | null>(null);
  const [recentSets, setRecentSets] = useState<RecentSet[]>([]);
  const [openingSet, setOpeningSet] = useState(false);
  const [importError, setImportError] = useState("");
  const welcomeAction = useRef(false);
  const browseImport = useCallback((path: string | undefined, signal: AbortSignal) =>
    client.current.browseImport(path, signal), []);
  const [setIcons, setSetIcons] = useState<SetIcons>({});
  useEffect(() => {
    if (!token || setPath) return;
    const controller = new AbortController();
    void client.current.recentSets(controller.signal).then((sets) => {
      if (!controller.signal.aborted) setRecentSets(sets);
    }).catch((error) => {
      if (!controller.signal.aborted) show(messageOf(error), "error");
    });
    return () => controller.abort();
  }, [token, base, setPath]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leaveDecision = useRef<((choice: "save" | "discard" | "cancel") => void) | null>(null);
  const canClose = useRef(false);
  const [setFields, setSetFields] = useState<SetDraft>(EMPTY_SET);
  const [setSavedFields, setSetSavedFields] = useState<SetDraft>(EMPTY_SET);
  const [textFields, setTextFields] = useState<TextFields>(defaultTextFields);
  const [changingTextFields, setChangingTextFields] = useState(false);
  const textFieldChange = useRef(false);
  const textFieldsRequest = useRef(0);
  const [cards, setCards] = useState<CardListEntry[]>([]);
  const [cardGrid, setCardGrid] = useState(initialGrid);
  const [selected, setSelected] = useState<string | null>(null);
  const [loadedCard, setLoadedCard] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [clipboardSet, setClipboardSet] = useState<string | null>(null);
  const clipboardSetRef = useRef<string | null>(null);
  const clipboardChain = useRef(Promise.resolve());
  const [draft, setCardDraft] = useState<Draft>(EMPTY_DRAFT);
  const [saved, setCardSaved] = useState<Draft>(EMPTY_DRAFT);
  const [supported, setSupported] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceId>("cards");
  const [openPanes, setOpenPanes] = useState<Record<Pane, boolean>>(INITIAL_OPEN_PANES);
  const [menu, setMenu] = useState<MenuName | null>(null);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const [notice, setNotice] = useState("");
  const [tone, setTone] = useState<Tone>("info");
  const [picture, setPicture] = useState<CardPicture | null>(null);
  const recentPictures = useRef(new Map<string, { revision: string; picture: CardPicture }>());
  const loadingPictures = useRef(new Map<string, { revision: string; request: Promise<CardPicture | null> }>());
  const [previewError, setPreviewError] = useState("");
  const [terminalSession, setTerminalSession] = useState<TerminalSession | null>(null);
  const [newLayout, setNewLayout] = useState("normal");
  const pictureRef = useRef(picture);
  pictureRef.current = picture;
  const pictureRequest = useRef(0);
  useEffect(() => {
    if (!setPath || !token) {
      setTerminalSession(null);
      return;
    }
    const session = new TerminalSession(setPath, token, base);
    setTerminalSession(session);
    return () => session.close();
  }, [setPath, token, base]);

  const [openPath, setOpenPath] = useState("");
  const [newPath, setNewPath] = useState("");
  const [newName, setNewName] = useState("Untitled Set");
  const [newCode, setNewCode] = useState("SET");
  const [exportPath, setExportPath] = useState("");
  const [artPath, setArtPath] = useState("");

  const setPathRef = useRef(setPath);
  const draftRef = useRef(draft);
  const savedRef = useRef(saved);
  const setFieldsRef = useRef(setFields);
  const setSavedFieldsRef = useRef(setSavedFields);
  const selectedRef = useRef(selected);
  const selectionRef = useRef(selection);
  const cardsRef = useRef(cards);
  const deletingCards = useRef(false);
  const supportedRef = useRef(supported);
  const revisionRef = useRef("");
  const setRevisionRef = useRef("");
  const epoch = useRef(0);
  const loadId = useRef(0);
  const selectionRequest = useRef(0);
  const cardTimer = useRef(0);
  const previewTimer = useRef(0);
  const previewBusy = useRef(false);
  const queuedPreview = useRef<(() => Promise<void>) | null>(null);
  const setTimer = useRef(0);
  const cardChain = useRef(Promise.resolve());
  const setChain = useRef(Promise.resolve());
  const menuRef = useRef<HTMLElement>(null);
  const workspaceRef = useRef(workspace);
  const dialogRef = useRef(dialog);
  const confirmLeaveRef = useRef(confirmLeave);
  const deleteCardsRef = useRef<() => Promise<void>>(async () => undefined);
  setPathRef.current = setPath;
  draftRef.current = draft;
  savedRef.current = saved;
  setFieldsRef.current = setFields;
  setSavedFieldsRef.current = setSavedFields;
  selectedRef.current = selected;
  selectionRef.current = selection;
  cardsRef.current = cards;
  supportedRef.current = supported;
  workspaceRef.current = workspace;
  dialogRef.current = dialog;
  confirmLeaveRef.current = confirmLeave;

  function show(text: string, next: Tone = "info") {
    setNotice(text);
    setTone(next);
  }

  function applySet(next: SetDraft, revision: string, draft = next) {
    setFieldsRef.current = draft;
    setSavedFieldsRef.current = next;
    setRevisionRef.current = revision;
    setSetFields(draft);
    setSetSavedFields(next);
  }

  function applySetDocument(document: SetDocument, revision: string) {
    setTextFields(definitionsFromStudio(document.boggled));
    applySet(draftFromSet(document), revision);
  }

  const unsaved = !!setPath && (dirty || (!!selected && !sameDraft(draft, saved)) || !sameDraft(setFields, setSavedFields));

  async function reloadCard(uuid: string, whenClean = false) {
    const path = setPathRef.current;
    if (!path) return;
    const id = ++loadId.current;
    const gen = epoch.current;
    const result = await client.current.getCard(path, uuid);
    if (id !== loadId.current || gen !== epoch.current || path !== setPathRef.current || selectedRef.current !== uuid) return;
    if (whenClean && !sameDraft(draftRef.current, savedRef.current)) return;
    const next = draftFromCard(result.card);
    const ok = isSupported(result.card);
    draftRef.current = next;
    savedRef.current = next;
    revisionRef.current = result.revision;
    supportedRef.current = ok;
    setCardDraft(next);
    setCardSaved(next);
    setLoadedCard(uuid);
    setPreviewError("");
    setSupported(ok);
    if (ok) await refreshPicture(uuid);
    else setPicture(null);
  }

  async function refreshPicture(uuid: string) {
    const path = setPathRef.current;
    if (!path) return;
    const id = ++pictureRequest.current;
    const gen = epoch.current;
    const revision = revisionRef.current;
    const fields = savedRef.current;
    const current = () => id === pictureRequest.current && gen === epoch.current &&
      path === setPathRef.current && uuid === selectedRef.current &&
      revision === revisionRef.current && sameDraft(draftRef.current, savedRef.current);
    try {
      const next = await loadSavedPicture(path, uuid, revision, fields);
      if (next && current()) displayPicture(next);
    } catch (err) {
      if (!current() || (err instanceof ApiError && err.status === 409)) return;
      setPreviewError(messageOf(err));
    }
  }

  function clearRecentPictures() {
    recentPictures.current.clear();
    loadingPictures.current.clear();
  }

  function loadSavedPicture(path: string, uuid: string, revision: string, fields: Draft): Promise<CardPicture | null> {
    const cached = recentPictures.current.get(uuid);
    if (cached?.revision === revision) {
      recentPictures.current.delete(uuid);
      recentPictures.current.set(uuid, cached);
      return Promise.resolve(cached.picture);
    }
    const loading = loadingPictures.current.get(uuid);
    if (loading?.revision === revision) return loading.request;

    const isCurrent = () => path === setPathRef.current && loadingPictures.current.get(uuid)?.request === request;
    const request: Promise<CardPicture | null> = client.current.picture(path, uuid).then(async ({ image, revision: received }) => {
      if (!isCurrent() || (received && received !== revision)) return null;
      await decodePicture(image);
      if (!isCurrent()) return null;
      const next = { image, name: fields.name, draft: fields };
      recentPictures.current.delete(uuid);
      recentPictures.current.set(uuid, { revision, picture: next });
      if (recentPictures.current.size > 24) {
        const oldest = recentPictures.current.keys().next().value;
        if (oldest) recentPictures.current.delete(oldest);
      }
      return next;
    }).finally(() => {
      if (isCurrent()) loadingPictures.current.delete(uuid);
    });
    loadingPictures.current.set(uuid, { revision, request });
    return request;
  }

  async function preloadCard(uuid: string) {
    const path = setPathRef.current;
    if (!path || uuid === selectedRef.current) return;
    const card = cards.find((item) => item.uuid === uuid);
    if (!card?.supported) return;
    await loadSavedPicture(path, uuid, card.revision, draftFromCard(card.document));
  }

  function displayPicture(next: CardPicture) {
    pictureRef.current = next;
    setPicture(next);
    if (sameDraft(next.draft, draftRef.current)) setPreviewError("");
  }

  async function presentPicture(
    result: { image: Blob },
    fields: Draft,
    current: () => boolean,
  ) {
    if (!current()) return;
    await decodePicture(result.image);
    if (current()) displayPicture({ image: result.image, name: fields.name, draft: fields });
  }

  function cancelQueuedPreview() {
    window.clearTimeout(previewTimer.current);
    queuedPreview.current = null;
  }

  async function runQueuedPreview() {
    const job = queuedPreview.current;
    if (previewBusy.current || !job) return;
    queuedPreview.current = null;
    previewBusy.current = true;
    try {
      await job();
    } finally {
      previewBusy.current = false;
      void runQueuedPreview();
    }
  }

  function scheduleDraftPicture() {
    cancelQueuedPreview();
    const path = setPathRef.current;
    const uuid = selectedRef.current;
    const gen = epoch.current;
    if (!path || !uuid || !supportedRef.current) return;
    const current = () => gen === epoch.current && path === setPathRef.current && uuid === selectedRef.current;
    previewTimer.current = window.setTimeout(() => {
      queuedPreview.current = async () => {
        const sent = draftRef.current;
        const revision = revisionRef.current;
        if (!current() || (pictureRef.current && sameDraft(sent, pictureRef.current.draft))) return;
        const stillRelevant = () => current() && revision === revisionRef.current &&
          (sameDraft(sent, draftRef.current) || !sameDraft(draftRef.current, savedRef.current));
        try {
          const result = await client.current.picture(path, uuid, { draft: sent, revision });
          if (result.revision !== revision) return;
          await presentPicture(result, sent, stillRelevant);
        } catch (err) {
          if (current() && revision === revisionRef.current && sameDraft(sent, draftRef.current) &&
            !(err instanceof ApiError && err.status === 409)) {
            setPreviewError(messageOf(err));
          }
        }
      };
      void runQueuedPreview();
    }, 30);
  }

  function patchSummary(uuid: string, card: CardDocument, revision: string) {
    setCards((list) =>
      list.map((item) =>
        item.uuid === uuid
          ? {
              ...item,
              document: card,
              revision,
              name: card.name ?? item.name,
              manaCost: card.manaCost ?? "",
              manaValue: card.manaValue ?? 0,
              type: card.type ?? "",
              power: card.power ?? "",
              toughness: card.toughness ?? "",
              rarity: card.rarity ?? "",
              number: card.number ?? "",
              colors: card.colors ?? [],
              supported: isSupported(card),
            }
          : item,
      ),
    );
  }

  async function commitCard() {
    const path = setPathRef.current;
    const uuid = selectedRef.current;
    if (!path || !uuid || !revisionRef.current) return;
    const sent = { ...draftRef.current };
    const previous = savedRef.current;
    if (sameDraft(sent, previous)) return;
    const gen = epoch.current;
    try {
      const result = await client.current.putCard(path, uuid, sent, previous, revisionRef.current);
      if (gen !== epoch.current || selectedRef.current !== uuid) return;
      clearRecentPictures();
      revisionRef.current = result.revision;
      const canonical = draftFromCard(result.card);
      if (sameDraft(draftRef.current, sent)) {
        draftRef.current = canonical;
        savedRef.current = canonical;
        setCardDraft(canonical);
        setCardSaved(canonical);
      } else {
        savedRef.current = sent;
        setCardSaved(sent);
        scheduleCard();
        scheduleDraftPicture();
      }
      patchSummary(uuid, result.card, result.revision);
      if (isSupported(result.card) && sameDraft(draftRef.current, savedRef.current) &&
        !(pictureRef.current && sameCardAppearance(canonical, pictureRef.current.draft))) {
        void refreshPicture(uuid);
      }
    } catch (err) {
      if (gen !== epoch.current) return;
      if (err instanceof ApiError && err.status === 409) {
        await reloadCard(uuid);
        show("The card changed on disk. Reloaded.", "error");
      } else {
        show(messageOf(err), "error");
      }
    }
  }

  async function commitSet() {
    const path = setPathRef.current;
    if (!path) return;
    const sent = { ...setFieldsRef.current };
    if (sameDraft(sent, setSavedFieldsRef.current)) return;
    const gen = epoch.current;
    try {
      const result = await client.current.putSet(
        path,
        { name: sent.name, code: sent.code, boggled: { designBrief: sent.designBrief, ...textPatch(sent, setSavedFieldsRef.current, "set") } },
        setRevisionRef.current,
      );
      if (gen !== epoch.current || setPathRef.current !== path) return;
      const canonical = draftFromSet(result.document);
      setRevisionRef.current = result.revision;
      if (sameDraft(setFieldsRef.current, sent)) {
        applySet(canonical, result.revision);
      } else {
        setSavedFieldsRef.current = sent;
        setSetSavedFields(sent);
        scheduleSet();
      }
    } catch (err) {
      if (gen !== epoch.current) return;
      show(messageOf(err), "error");
    }
  }

  const commitCardRef = useRef(commitCard);
  const commitSetRef = useRef(commitSet);
  commitCardRef.current = commitCard;
  commitSetRef.current = commitSet;

  function flushCard() {
    window.clearTimeout(cardTimer.current);
    const gen = epoch.current;
    const run = cardChain.current.then(() => {
      if (gen === epoch.current) return commitCardRef.current();
    });
    cardChain.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function flushSet() {
    window.clearTimeout(setTimer.current);
    const run = setChain.current.then(() => commitSetRef.current());
    setChain.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function scheduleCard() {
    window.clearTimeout(cardTimer.current);
    cardTimer.current = window.setTimeout(() => {
      void flushCard();
    }, 400);
  }

  function scheduleSet() {
    window.clearTimeout(setTimer.current);
    setTimer.current = window.setTimeout(() => {
      void flushSet();
    }, 400);
  }

  async function saveWorkspace() {
    const path = setPathRef.current;
    if (!path || textFieldChange.current) return false;
    setSaving(true);
    try {
      await Promise.all([flushCard(), flushSet()]);
      if ((selectedRef.current && !sameDraft(draftRef.current, savedRef.current)) ||
        !sameDraft(setFieldsRef.current, setSavedFieldsRef.current)) {
        return false;
      }
      const result = await client.current.saveWorkspace(path);
      setDirty(result.dirty);
      if (result.setRevision && !result.replaced.includes("set.json")) setRevisionRef.current = result.setRevision;
      return true;
    } catch (error) {
      show(messageOf(error), "error");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function mayLeave() {
    const path = setPathRef.current;
    if (!path || !unsaved) return true;
    if (leaveDecision.current) return false;
    setConfirmLeave(true);
    const decision = await new Promise<"save" | "discard" | "cancel">((resolve) => { leaveDecision.current = resolve; });
    try {
      if (decision === "cancel") return false;
      if (decision === "save") return await saveWorkspace();
      const generation = ++epoch.current;
      window.clearTimeout(cardTimer.current);
      window.clearTimeout(setTimer.current);
      cancelQueuedPreview();
      await Promise.all([cardChain.current, setChain.current]);
      await client.current.discardWorkspace(path);
      setDirty(false);
      clearRecentPictures();
      await refreshAfterHistory(path, generation);
      return true;
    } finally {
      setConfirmLeave(false);
    }
  }

  function decideLeave(choice: "save" | "discard" | "cancel") {
    const resolve = leaveDecision.current;
    leaveDecision.current = null;
    resolve?.(choice);
  }

  async function closeWorkspace() {
    const path = setPathRef.current;
    if (!path || !await mayLeave()) return;
    await client.current.close(path);
    clearRecentPictures();
    setDirty(false);
    setPathRef.current = null;
    setSetPath(null);
    clipboardSetRef.current = null;
    setClipboardSet(null);
    setCards([]);
    selectedRef.current = null;
    setSelected(null);
    selectionRef.current = [];
    setSelection([]);
    setPicture(null);
  }

  async function closeWindow() {
    if (!await mayLeave()) return;
    const path = setPathRef.current;
    if (path) await client.current.close(path);
    canClose.current = true;
    try {
      await windowControl("close");
    } catch (error) {
      canClose.current = false;
      throw error;
    }
  }

  function updateDraft(key: keyof Draft, value: string, immediate = false) {
    const next = { ...draftRef.current, [key]: value };
    draftRef.current = next;
    setCardDraft(next);
    if (!isTextDraftKey(key)) scheduleDraftPicture();
    if (immediate) void flushCard();
    else scheduleCard();
  }

  function updateSet(key: keyof SetDraft, value: string) {
    const next = { ...setFieldsRef.current, [key]: value };
    setFieldsRef.current = next;
    setSetFields(next);
    scheduleSet();
  }

  function togglePane(pane: Pane) {
    setOpenPanes((current) => ({ ...current, [pane]: !current[pane] }));
  }

  function hidePane(pane: Pane) {
    setOpenPanes((current) => current[pane] ? { ...current, [pane]: false } : current);
  }

  async function loadWorkspace(path: string) {
    const previous = setPathRef.current;
    const status = await client.current.workspace(path);
    const [setResult, list, icons] = await Promise.all([
      client.current.getSet(path), client.current.listCards(path), client.current.setIcons(path),
    ]);
    if (previous && previous !== path) await client.current.close(previous);
    clearRecentPictures();
    setDirty(status.dirty);
    setPathRef.current = path;
    setSetPath(path);
    clipboardSetRef.current = status.hasCopiedCards ? path : null;
    setClipboardSet(clipboardSetRef.current);
    applySetDocument(setResult.document, setResult.revision);
    setCards(list);
    setSetIcons(icons);
    const nextGrid = { ...cardGrid, filters: {} };
    const first = matchingCards(list, visibleColumns(cardColumns(list), nextGrid), nextGrid)[0]?.uuid ?? null;
    ++selectionRequest.current;
    revisionRef.current = "";
    setLoadedCard(null);
    selectedRef.current = first;
    setSelected(first);
    selectionRef.current = first ? [first] : [];
    setSelection(selectionRef.current);
    supportedRef.current = false;
    setSupported(false);
    setPicture(null);
    setPreviewError("");
    setWorkspace("cards");
    setOpenPanes(INITIAL_OPEN_PANES);
    setCardGrid(nextGrid);
    setDialog(null);
    setMenu(null);
    setNotice("");
    if (first) void reloadCard(first).catch((error) => {
      if (path === setPathRef.current && first === selectedRef.current) show(messageOf(error), "error");
    });
  }

  async function changeTextField(scope: TextScope, change: { label: string } | { key: string }) {
    const path = setPathRef.current;
    if (!path || textFieldChange.current) return;
    textFieldChange.current = true;
    setChangingTextFields(true);
    try {
      await Promise.all([flushCard(), flushSet()]);
      if (path !== setPathRef.current) return;
      if ((selectedRef.current && !sameDraft(draftRef.current, savedRef.current))
        || !sameDraft(setFieldsRef.current, setSavedFieldsRef.current)) return;
      const result = await client.current.changeTextField(path, scope, change);
      if (path !== setPathRef.current) return;
      setDirty(result.dirty);
      await refreshTextFields(path);
    } catch (error) {
      if (path === setPathRef.current) show(messageOf(error), "error");
    } finally {
      textFieldChange.current = false;
      setChangingTextFields(false);
    }
  }

  async function refreshTextFields(path: string) {
    const request = ++textFieldsRequest.current;
    const uuid = selectedRef.current;
    const revision = revisionRef.current;
    const setRevision = setRevisionRef.current;
    const [set, list, face] = await Promise.all([
      client.current.getSet(path),
      client.current.listCards(path),
      uuid && revision ? client.current.getCard(path, uuid) : null,
    ]);
    if (path !== setPathRef.current || request !== textFieldsRequest.current) return;
    const fields = definitionsFromStudio(set.document.boggled);
    if (setRevision === setRevisionRef.current || set.revision === setRevisionRef.current) {
      const canonical = draftFromSet(set.document);
      applySet(canonical, set.revision, preserveDraft(canonical, setFieldsRef.current, setSavedFieldsRef.current, fields.set));
    }
    if (face && uuid === selectedRef.current && (revision === revisionRef.current || face.revision === revisionRef.current)) {
      const canonical = draftFromCard(face.card);
      draftRef.current = preserveDraft(canonical, draftRef.current, savedRef.current, fields.cards);
      savedRef.current = canonical;
      revisionRef.current = face.revision;
      setCardDraft(draftRef.current);
      setCardSaved(canonical);
    }
    setCards(list);
    setTextFields(fields);
  }

  async function openImport(path: string) {
    if (welcomeAction.current) return;
    welcomeAction.current = true;
    setDialog(null);
    setOpeningSet(true);
    try {
      if (await mayLeave()) await loadWorkspace(await client.current.importPath(path));
    } catch (error) {
      setImportError(error instanceof ApiError && [400, 404, 422].includes(error.status)
        ? "This file or folder is not a supported BSS set folder or MSE set file."
        : messageOf(error));
    } finally {
      welcomeAction.current = false;
      setOpeningSet(false);
    }
  }

  async function openFromWelcome(open: () => Promise<string>) {
    if (welcomeAction.current) return;
    welcomeAction.current = true;
    setOpeningSet(true);
    try {
      await loadWorkspace(await open());
    } catch (error) {
      show(messageOf(error), "error");
    } finally {
      welcomeAction.current = false;
      setOpeningSet(false);
    }
  }

  async function refreshSetIcons(path: string) {
    const icons = await client.current.setIcons(path);
    if (path === setPathRef.current) setSetIcons(icons);
  }

  async function uploadSetIcon(rarity: SetRarity, file: File) {
    const path = setPathRef.current;
    if (!path) return;
    const png = await iconBase64(file);
    if (path !== setPathRef.current) return;
    await client.current.putSetIcon(path, rarity, png);
    if (path !== setPathRef.current) return;
    setDirty(true);
    clearRecentPictures();
    await refreshSetIcons(path);
    if (selectedRef.current) await refreshPicture(selectedRef.current);
  }

  async function refreshAfterHistory(path: string, gen: number) {
    const current = () => path === setPathRef.current && gen === epoch.current;
    try {
      const [setResult, list] = await Promise.all([client.current.getSet(path), client.current.listCards(path)]);
      if (!current()) return;
      applySetDocument(setResult.document, setResult.revision);
      setCards(list);
      await refreshSetIcons(path);
      if (!current()) return;
      const uuid = selectedRef.current;
      if (uuid && list.some((card) => card.uuid === uuid)) await reloadCard(uuid);
      else {
        selectedRef.current = null;
        setSelected(null);
        setPicture(null);
      }
    } catch {
      if (!current()) return;
      setPathRef.current = null;
      setSetPath(null);
      setCards([]);
      selectedRef.current = null;
      setSelected(null);
      setPicture(null);
    }
  }

  async function history(kind: "undo" | "redo") {
    const path = setPathRef.current;
    if (!path) return;
    const gen = ++epoch.current;
    window.clearTimeout(cardTimer.current);
    window.clearTimeout(setTimer.current);
    cancelQueuedPreview();
    clearRecentPictures();
    try {
      await cardChain.current;
      if (path !== setPathRef.current) return;
      if (kind === "undo") await client.current.undo(path);
      else await client.current.redo(path);
      await refreshAfterHistory(path, gen);
    } catch (err) {
      show(messageOf(err), "error");
    }
  }

  const historyRef = useRef(history);
  historyRef.current = history;
  const saveRef = useRef(saveWorkspace);
  saveRef.current = saveWorkspace;
  const closeRef = useRef(closeWindow);
  closeRef.current = closeWindow;
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;

  useEffect(() => {
    if ("__TAURI_INTERNALS__" in window) {
      let disposed = false;
      let stop: (() => void) | undefined;
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested((event) => {
        if (canClose.current) return;
        event.preventDefault();
        void closeRef.current().catch((error) => show(messageOf(error), "error"));
      })).then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      }).catch(() => undefined);
      return () => { disposed = true; stop?.(); };
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsavedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  function openNewCard() {
    if (!setPathRef.current || dialogRef.current || confirmLeaveRef.current) return;
    setNewLayout("normal");
    setDialog("card");
  }

  const openNewCardRef = useRef(openNewCard);
  openNewCardRef.current = openNewCard;
  const showRef = useRef(show);
  showRef.current = show;
  const cardListCommandRef = useRef(runCardListCommand);
  cardListCommandRef.current = runCardListCommand;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const listCommand = cardListShortcut(event, os);
      if (listCommand && workspaceRef.current === "cards" && !dialogRef.current && !confirmLeaveRef.current
        && event.target instanceof Element && event.target.closest(".pane-cards") && !textEntryTarget(event.target)) {
        event.preventDefault();
        if (!event.repeat) cardListCommandRef.current(listCommand);
        return;
      }
      const ctrl = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && key === "s") {
        event.preventDefault();
        if (unsavedRef.current) void saveRef.current();
        return;
      }
      const addCard = ctrl && key === "n" && !event.shiftKey && !event.altKey;
      const removeCards = event.key === "Delete" && !ctrl && !event.altKey && !event.shiftKey
        && selectionRef.current.length > 0;
      if (addCard || removeCards) {
        const pane = document.querySelector(".pane-cards");
        const listActive = workspaceRef.current === "cards"
          && !dialogRef.current
          && !confirmLeaveRef.current
          && !textEntryTarget(event.target)
          && pane instanceof HTMLElement
          && pane.getClientRects().length > 0;
        if (listActive) {
          event.preventDefault();
          if (addCard) openNewCardRef.current();
          else void deleteCardsRef.current().catch((err) => showRef.current(messageOf(err), "error"));
          return;
        }
      }
      if (!ctrl) return;
      const undo = key === "z" && !event.shiftKey;
      const redo = key === "y" || (key === "z" && event.shiftKey);
      if (!undo && !redo) return;
      const target = event.target;
      if (target instanceof Element && target.closest(".terminal")) return;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (target.dataset.saved !== undefined && target.value !== target.dataset.saved) return;
      }
      event.preventDefault();
      void historyRef.current(undo ? "undo" : "redo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [os]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  useEffect(() => {
    if (!setPath || !token) return;
    const ctrl = new AbortController();
    let timer = 0;
    const replaced = new Set<string>();
    const kick = (name: string, data: { dirty?: boolean; replaced?: string[] }) => {
      if (name === "text-fields") {
        if (typeof data.dirty === "boolean") setDirty(data.dirty);
        if (!textFieldChange.current) void refreshTextFields(setPath).catch((error) => {
          if (!ctrl.signal.aborted) show(messageOf(error), "error");
        });
        return;
      }
      // The workspace event reports actual replacements, including whether an
      // on-disk notification was just an echo of our own save.
      if (name !== "workspace" && name !== "rescan") return;
      if (typeof data.dirty === "boolean") setDirty(data.dirty);
      if (name === "workspace" && !data.replaced?.length) return;
      clearRecentPictures();
      for (const path of data.replaced ?? []) replaced.add(path);
      const uuid = selectedRef.current;
      if (uuid && (replaced.has(`cards/${uuid}.json`) || replaced.has(`tokens/${uuid}.json`))) {
        window.clearTimeout(cardTimer.current);
        cancelQueuedPreview();
      }
      if (replaced.has("set.json")) window.clearTimeout(setTimer.current);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const path = setPathRef.current;
        if (!path) return;
        const changes = new Set(replaced);
        replaced.clear();
        const replacedSet = changes.has("set.json");
        const replacedIcons = name === "rescan" || [...changes].some((path) => path.startsWith("symbols/"));
        if (replacedIcons) void refreshSetIcons(path).catch(() => undefined);
        void client.current
          .listCards(path)
          .then((list) => {
            if (ctrl.signal.aborted || path !== setPathRef.current) return undefined;
            setCards(list);
            const uuid = selectedRef.current;
            if (!uuid) return undefined;
            if (!list.some((card) => card.uuid === uuid)) {
              selectedRef.current = null;
              setSelected(null);
              setPicture(null);
              return undefined;
            }
            const replacedCard = changes.has(`cards/${uuid}.json`) || changes.has(`tokens/${uuid}.json`);
            if (replacedCard || sameDraft(draftRef.current, savedRef.current)) return reloadCard(uuid, !replacedCard);
            if (replacedIcons) scheduleDraftPicture();
            return undefined;
          })
          .then(() => {
            if (ctrl.signal.aborted || (!replacedSet && !sameDraft(setFieldsRef.current, setSavedFieldsRef.current))) return undefined;
            return client.current.getSet(path).then((result) => {
              if (setPathRef.current !== path) return;
              if (!replacedSet && !sameDraft(setFieldsRef.current, setSavedFieldsRef.current)) return;
              applySetDocument(result.document, result.revision);
            });
          })
          .catch(() => undefined);
      }, 80);
    };
    void readEvents(base, token, setPath, ctrl.signal, kick).catch(() => undefined);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      window.clearTimeout(cardTimer.current);
      window.clearTimeout(setTimer.current);
      cancelQueuedPreview();
    };
  }, [setPath, token, base]);

  useEffect(() => {
    const title = taskbarTitle(setSavedFields);
    document.title = title;
    if (!("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      if (!cancelled) return getCurrentWindow().setTitle(title);
      return undefined;
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [setSavedFields.name, setSavedFields.code]);

  useEffect(() => {
    const known = new Set(cards.map((card) => card.uuid));
    const next = selection.filter((id) => known.has(id));
    if (next.length === selection.length) return;
    selectionRef.current = next;
    setSelection(next);
  }, [cards, selection]);

  function applySelection(active: string | null, ids: string[]) {
    const seen = new Set<string>();
    const next: string[] = [];
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    if (active && !seen.has(active)) next.push(active);
    const stored = active ? next : [];
    const selectionUnchanged = stored.length === selectionRef.current.length
      && stored.every((id, index) => id === selectionRef.current[index]);
    if (!selectionUnchanged) {
      selectionRef.current = stored;
      setSelection(stored);
    }
    if (active === selectedRef.current) return;
    if (!active) {
      selectionRequest.current += 1;
      selectedRef.current = null;
      setSelected(null);
      setPicture(null);
      supportedRef.current = false;
      setSupported(false);
      return;
    }
    void chooseCard(active);
  }

  async function chooseCard(uuid: string) {
    const request = ++selectionRequest.current;
    const path = setPathRef.current;
    if (uuid === selectedRef.current) return;
    await flushCard();
    if (request !== selectionRequest.current || path !== setPathRef.current || uuid === selectedRef.current) return;
    const remembered = recentPictures.current.get(uuid);
    const cached = remembered?.revision === cards.find((card) => card.uuid === uuid)?.revision ? remembered?.picture : undefined;
    if (cached) displayPicture(cached);
    setPreviewError("");
    supportedRef.current = false;
    setSupported(false);
    revisionRef.current = "";
    setLoadedCard(null);
    selectedRef.current = uuid;
    setSelected(uuid);
    try {
      await reloadCard(uuid);
    } catch (err) {
      if (uuid === selectedRef.current) show(messageOf(err), "error");
    }
  }

  async function createCard(layout: string) {
    const path = setPathRef.current;
    if (!path) return;
    await flushCard();
    const card = await client.current.createCard(path, layout);
    const list = await client.current.listCards(path);
    setCards(list);
    const uuid = String(card.uuid ?? "");
    setPicture(null);
    setPreviewError("");
    supportedRef.current = false;
    setSupported(false);
    revisionRef.current = "";
    setLoadedCard(null);
    selectionRef.current = [uuid];
    setSelection([uuid]);
    selectedRef.current = uuid;
    setSelected(uuid);
    await reloadCard(uuid);
    setWorkspace("cards");
    setDialog(null);
  }

  function runCardListCommand(action: CardListCommand) {
    const path = setPathRef.current;
    if (!path || dialogRef.current || confirmLeaveRef.current) return;
    if (action === "select-all-cards") {
      const active = selectedRef.current;
      if (visibleCardIds.length) {
        applySelection(active && visibleCardIds.includes(active) ? active : visibleCardIds[0], visibleCardIds);
      }
      return;
    }
    const ids = selectionRef.current;
    if (action === "copy-cards" && ids.length === 0) return;
    clipboardChain.current = clipboardChain.current.then(async () => {
      if (path !== setPathRef.current) return;
      if (action === "copy-cards") {
        await flushCard();
        if (path !== setPathRef.current) return;
        await client.current.copyCards(path, ids);
        if (path !== setPathRef.current) return;
        clipboardSetRef.current = path;
        setClipboardSet(path);
        return;
      }
      if (clipboardSetRef.current !== path) return;
      await Promise.all([flushCard(), flushSet()]);
      if (path !== setPathRef.current) return;
      const pasted = await client.current.pasteCards(path);
      if (path !== setPathRef.current) return;
      setDirty(true);
      const list = await client.current.listCards(path);
      if (path !== setPathRef.current) return;
      setCards(list);
      applySelection(pasted[0] ?? null, pasted);
    }).catch((error) => {
      if (path === setPathRef.current) show(messageOf(error), "error");
    });
  }

  async function deleteSelected() {
    const path = setPathRef.current;
    if (!path || deletingCards.current) return;
    const byId = new Map(cardsRef.current.map((card) => [card.uuid, card]));
    const pending = selectionRef.current.filter((id) => byId.has(id));
    if (!pending.length) return;
    deletingCards.current = true;
    selectionRequest.current += 1;
    const removed = new Set<string>();
    try {
      for (const uuid of pending) {
        if (removed.has(uuid)) continue;
        await client.current.deleteCard(path, uuid);
        removed.add(uuid);
        for (const other of byId.get(uuid)?.otherFaceIds ?? []) removed.add(other);
      }
    } finally {
      try {
        if (path !== setPathRef.current) return;
        clearRecentPictures();
        const list = await client.current.listCards(path).catch(() => cardsRef.current.filter((card) => !removed.has(card.uuid)));
        if (path !== setPathRef.current) return;
        setCards(list);
        const known = new Set(list.map((card) => card.uuid));
        const ids = selectionRef.current.filter((id) => known.has(id) && !removed.has(id));
        const active = selectedRef.current && known.has(selectedRef.current) && !removed.has(selectedRef.current)
          ? selectedRef.current : ids[0] ?? null;
        const stored = active && !ids.includes(active) ? [active, ...ids] : active ? ids : [];
        selectionRef.current = stored;
        setSelection(stored);
        if (active === selectedRef.current) return;
        if (!active) {
          selectedRef.current = null;
          setSelected(null);
          setPicture(null);
          supportedRef.current = false;
          setSupported(false);
          return;
        }
        void chooseCard(active);
      } finally {
        deletingCards.current = false;
      }
    }
  }
  deleteCardsRef.current = deleteSelected;

  async function useArt(imagePath: string) {
    const path = setPathRef.current;
    const uuid = selectedRef.current;
    if (!path || !uuid) return;
    await flushCard();
    const result = await client.current.setArt(path, uuid, imagePath, revisionRef.current);
    clearRecentPictures();
    revisionRef.current = result.revision;
    patchSummary(uuid, result.card, result.revision);
    if (isSupported(result.card)) await refreshPicture(uuid);
    show("Illustration set");
    setDialog(null);
  }

  const shown = useMemo(() =>
    cards.map((card) => card.uuid === selected && supported ? {
      ...card, name: draft.name, type: draft.type, manaCost: draft.manaCost,
      power: draft.power, toughness: draft.toughness, rarity: draft.rarity, number: draft.number,
    } : card),
    [cards, draft.name, draft.type, draft.manaCost, draft.power, draft.toughness,
      draft.rarity, draft.number, selected, supported]);

  const visibleCardIds = useMemo(() =>
    matchingCards(shown, visibleColumns(cardColumns(shown), cardGrid), cardGrid).map(({ uuid }) => uuid),
    [shown, cardGrid]);
  const cardCounts = useMemo(() => cardSelectionCounts(cards, selection), [cards, selection]);

  const faces = useMemo(() => {
    const current = cards.find((card) => card.uuid === selected);
    if (!current?.otherFaceIds?.length) return [];
    const ids = new Set([current.uuid, ...current.otherFaceIds]);
    return cards.filter((card) => ids.has(card.uuid)).sort((a, b) => a.side.localeCompare(b.side));
  }, [cards, selected]);

  if (!token) {
    return (
      <form
        className="gate"
        onSubmit={(event) => {
          event.preventDefault();
          const next = tokenInput.trim();
          if (next) setToken(next);
        }}
      >
        <h1>Boggled Set Studio</h1>
        <label>
          Server token
          <input aria-label="Server token" value={tokenInput} onChange={(event) => setTokenInput(event.target.value)} />
        </label>
        <button type="submit">Connect</button>
        <ThemeToggle />
      </form>
    );
  }

  function openMenuAction(name: DialogName) {
    setMenu(null);
    setDialog(name);
  }

  return (
    <div className="app">
      {shell && (
        <header className="titlebar" data-tauri-drag-region>
          <img className="easel-icon" src="/brushstroke-easel.png" alt="" />
          <strong>{studioTitle(setSavedFields)}</strong>
          <div className="window-controls">
            <button type="button" className="window-control" aria-label="Minimize" onClick={() => void windowControl("minimize")}>
              <WindowIcon kind="minimize" />
            </button>
            <button type="button" className="window-control" aria-label="Maximize" onClick={() => void windowControl("toggleMaximize")}>
              <WindowIcon kind="maximize" />
            </button>
            <button type="button" className="window-control close" aria-label="Close"
              onClick={() => void closeWindow().catch((error) => show(messageOf(error), "error"))}>
              <WindowIcon kind="close" />
            </button>
          </div>
        </header>
      )}
      <nav className="menubar" aria-label="Menu" ref={menuRef}>
        <Menu label="File" open={menu === "file"} onToggle={() => setMenu(menu === "file" ? null : "file")}>
          <MenuItem label="New set" onClick={() => openMenuAction("new")} />
          <MenuItem label="Open set" onClick={() => openMenuAction("open")} />
          <MenuItem label="Import" disabled={openingSet} onClick={() => openMenuAction("import")} />
          <MenuItem
            label="Export MTGJSON"
            disabled={!setPath}
            onClick={() => {
              setMenu(null);
              setDialog("export");
            }}
          />
          <MenuItem
            label="Save"
            disabled={!unsaved || saving}
            onClick={() => { setMenu(null); void saveWorkspace(); }}
          />
          <MenuItem
            label="Close set"
            disabled={!setPath}
            onClick={() => {
              setMenu(null);
              void closeWorkspace().catch((error) => show(messageOf(error), "error"));
            }}
          />
        </Menu>
        <Menu label="Edit" open={menu === "edit"} onToggle={() => setMenu(menu === "edit" ? null : "edit")}>
          <MenuItem
            label="Undo"
            disabled={!setPath}
            onClick={() => {
              setMenu(null);
              void history("undo");
            }}
          />
          <MenuItem
            label="Redo"
            disabled={!setPath}
            onClick={() => {
              setMenu(null);
              void history("redo");
            }}
          />
          <MenuItem
            label={`Copy (${shortcutLabel(os, "C")})`}
            disabled={cardCounts.selected === 0}
            onClick={() => {
              setMenu(null);
              runCardListCommand("copy-cards");
            }}
          />
          <MenuItem
            label={`Paste (${shortcutLabel(os, "V")})`}
            disabled={!setPath || clipboardSet !== setPath}
            onClick={() => {
              setMenu(null);
              runCardListCommand("paste-cards");
            }}
          />
          <MenuItem
            label={`Select All (${shortcutLabel(os, "A")})`}
            disabled={visibleCardIds.length === 0}
            onClick={() => {
              setMenu(null);
              runCardListCommand("select-all-cards");
            }}
          />
          <MenuItem
            label={`Add Card (${shortcutLabel(os, "N")})`}
            disabled={!setPath}
            onClick={() => {
              setMenu(null);
              openNewCard();
            }}
          />
          <MenuItem
            label="Remove Card(s) (Delete)"
            disabled={cardCounts.selected === 0}
            onClick={() => {
              setMenu(null);
              void deleteSelected().catch((err) => show(messageOf(err), "error"));
            }}
          />
        </Menu>
        <Menu label="Help" open={menu === "help"} onToggle={() => setMenu(menu === "help" ? null : "help")}>
          <MenuItem
            label="About"
            onClick={() => {
              setMenu(null);
              setDialog("help");
            }}
          />
        </Menu>
        <div className="menubar-end">
          {setPath && notice && (
            <span className={tone === "error" ? "notice error" : "notice"} role={tone === "error" ? "alert" : "status"}>
              {notice}
            </span>
          )}
          {setPath && (
            <button type="button" className="save-set" aria-label="Save set" title={`Save set (${shortcutLabel(os, "S")})`}
              disabled={!unsaved || saving || changingTextFields} onClick={() => void saveWorkspace()}>
              <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M3 3h11l3 3v11H3zM6 3v5h7V3M6 17v-5h8v5" />
              </svg>
              Save
            </button>
          )}
          {setPath && <span className="menu-divider" aria-hidden="true" />}
          <ThemeToggle />
        </div>
      </nav>
      {setPath && <WorkspaceBar workspace={workspace} open={openPanes} onWorkspace={setWorkspace} onToggle={togglePane} />}
      {!setPath ? (
        <Welcome recent={recentSets} busy={openingSet}
          create={() => void openFromWelcome(() => client.current.init())}
          open={(path) => void openFromWelcome(() => client.current.open(path))}
          importSet={() => openMenuAction("import")}
          notice={notice && (
            <p className={tone === "error" ? "notice error" : "notice"} role={tone === "error" ? "alert" : "status"}>
              {notice}
            </p>
          )} />
      ) : (
        <Workspace
          view={{
            selected, selection, supported, draft, saved, picture, previewError, faces, cards: shown, cardGrid,
            setDraft: setFields, setSaved: setSavedFields, setIcons, hasSet: !!setPath, unsaved, os, cardCounts,
            textFields, changingTextFields, loadedCard,
          }}
          transport={terminalSession} workspace={workspace} openPanes={openPanes} hide={hidePane}
          update={updateDraft} flush={() => void flushCard()}
          updateSet={updateSet} flushSet={() => void flushSet()}
          changeTextField={(scope, change) => void changeTextField(scope, change)}
          uploadSetIcon={(rarity, file) => void uploadSetIcon(rarity, file).catch((error) => show(messageOf(error), "error"))}
          choose={(id, ids) => applySelection(id, ids ?? (id ? [id] : []))}
          newCard={openNewCard}
          cardListCommand={runCardListCommand}
          deleteCards={() => { void deleteSelected().catch((err) => show(messageOf(err), "error")); }}
          illustrate={() => { if (selectedRef.current) setDialog("art"); }}
          preload={(id) => void preloadCard(id).catch(() => undefined)}
          changeCardGrid={(edit) => setCardGrid((current) => changeGrid(current, edit))}
          save={() => { if (unsaved) void saveWorkspace(); }}
          history={(kind) => void history(kind)} report={(error) => show(error, "error")}
        />
      )}
      {dialog === "card" && (
        <Dialog title="Add card" onClose={() => setDialog(null)} submitLabel="Create card"
          onSubmit={() => {
            void createCard(newLayout).catch((err) => show(messageOf(err), "error"));
          }}>
          <label className="field">
            <span>Layout</span>
            <select value={newLayout} onChange={(event) => setNewLayout(event.target.value)}>
              {layouts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </Dialog>
      )}
      {dialog === "open" && (
        <Dialog
          title="Open set"
          onClose={() => setDialog(null)}
          onSubmit={(form) => {
            const path = fieldValue(form, "path");
            setOpenPath(path);
            void mayLeave()
              .then((leave) => leave ? client.current.open(path).then(loadWorkspace) : undefined)
              .catch((err) => show(messageOf(err), "error"));
          }}
          submitLabel="Open"
        >
          <Field label="Set folder" name="path" value={openPath} onChange={setOpenPath} pick="folder" />
        </Dialog>
      )}
      {dialog === "new" && (
        <Dialog
          title="New set"
          onClose={() => setDialog(null)}
          onSubmit={(form) => {
            const path = fieldValue(form, "path");
            const name = fieldValue(form, "name");
            const code = fieldValue(form, "code");
            setNewPath(path);
            setNewName(name);
            setNewCode(code);
            void mayLeave()
              .then((leave) => leave ? client.current.init(path, name, code).then(loadWorkspace) : undefined)
              .catch((err) => show(messageOf(err), "error"));
          }}
          submitLabel="Create set"
        >
          <Field label="New set folder" name="path" value={newPath} onChange={setNewPath} pick="folder" />
          <Field label="Set name" name="name" value={newName} onChange={setNewName} />
          <Field label="Set code" name="code" value={newCode} onChange={setNewCode} />
        </Dialog>
      )}
      {dialog === "import" && <ImportPicker browse={browseImport} close={() => setDialog(null)} open={(path) => void openImport(path)} />}
      {importError && <ImportError message={importError} close={() => setImportError("")} />}
      {confirmLeave && (
        <div className="scrim unsaved-scrim">
          <section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title"
            onKeyDown={(event) => { if (event.key === "Escape") decideLeave("cancel"); }}>
            <h2 id="unsaved-title">Unsaved changes</h2>
            <p>Save your changes before leaving this set?</p>
            <div className="dialog-actions">
              <button type="button" autoFocus onClick={() => decideLeave("cancel")}>Cancel</button>
              <button type="button" onClick={() => decideLeave("discard")}>Discard</button>
              <button type="button" onClick={() => decideLeave("save")}>Save</button>
            </div>
          </section>
        </div>
      )}
      {dialog === "export" && (
        <Dialog
          title="Export"
          onClose={() => setDialog(null)}
          onSubmit={(form) => {
            const path = fieldValue(form, "path");
            setExportPath(path);
            void client.current
              .exportSet(setPathRef.current ?? "", path)
              .then((result) => {
                show(`Exported ${result.path}`);
                setDialog(null);
              })
              .catch((err) => show(messageOf(err), "error"));
          }}
          submitLabel="Export set"
        >
          <Field label="Export path" name="path" value={exportPath} onChange={setExportPath} pick="save" />
        </Dialog>
      )}
      {dialog === "art" && (
        <Dialog
          title="Set illustration"
          onClose={() => setDialog(null)}
          onSubmit={(form) => {
            const path = fieldValue(form, "path");
            setArtPath(path);
            void useArt(path).catch((err) => show(messageOf(err), "error"));
          }}
          submitLabel="Use illustration"
        >
          <Field label="Illustration" name="path" value={artPath} onChange={setArtPath} pick="file" />
        </Dialog>
      )}
      {dialog === "help" && (
        <div className="scrim" onMouseDown={() => setDialog(null)}>
          <div className="dialog" role="dialog" aria-label="About" onMouseDown={(event) => event.stopPropagation()}>
            <h2>About</h2>
            <p>Boggled Set Studio edits a Magic set folder on this computer.</p>
            <button type="button" onClick={() => setDialog(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Menu({
  label,
  open,
  onToggle,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="menu">
      <button type="button" aria-expanded={open} aria-haspopup="menu" onClick={onToggle}>
        {label}
      </button>
      {open && (
        <div role="menu" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

function MenuItem({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
}

function Dialog({
  title,
  submitLabel,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (form: HTMLFormElement) => void;
  children: ReactNode;
}) {
  return (
    <div className="scrim" onMouseDown={onClose}>
      <form
        className="dialog"
        role="dialog"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(event.currentTarget);
        }}
      >
        <h2>{title}</h2>
        {children}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit">{submitLabel}</button>
        </div>
      </form>
    </div>
  );
}

function fieldValue(form: HTMLFormElement, name: string): string {
  const element = form.elements.namedItem(name);
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.value;
  return "";
}

function Field({
  label,
  value,
  onChange,
  id,
  pick,
  name,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  id?: string;
  pick?: "folder" | "file" | "save";
  name?: string;
}) {
  const shell = new URLSearchParams(location.search).get("shell") === "1";
  const command = pick === "folder" ? "pick_folder" : pick === "file" ? "pick_file" : "save_file";
  return (
    <label className="field">
      <span>{label}</span>
      <span className="path-row">
        <input
          id={id}
          name={name}
          aria-label={label}
          value={value}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
        {shell && pick && (
          <button
            type="button"
            onClick={() => {
              void nativePick(command).then((path) => {
                if (path) onChange(path);
              });
            }}
          >
            Browse
          </button>
        )}
      </span>
    </label>
  );
}
