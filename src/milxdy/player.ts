import { readingMotionDisclosure } from "./motion-policy";
import { createReadingStatusView, type ReadingSchedule } from "./reading-status";
import { createOcrProgressView, updateOcrProgressView } from "./ocr-progress-view";
import { icon } from "./icons";
import { postReadingAssetUrl } from "./assetUrl";
import type { BoundarySupport } from "./speech";
import type { OcrProgress } from "./ocr";
import type { PostReadingSettings, SpeechState, VoiceGenderFilter } from "./shared/types";
import { knownVoiceBoundarySupport } from "./voiceSupport";
type PlayerActions = {
  onPauseResume: () => void;
  onStop: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onNextChunk: () => void;
  onPreviousChunk: () => void;
  onSkipOcr: () => void;
  onSettingsChange: (settings: PostReadingSettings) => void;
  onBoundarySupportChange: (results: Record<string, BoundarySupport>) => void;
  getVoices: () => SpeechSynthesisVoice[];
  getPreferredVoice: () => SpeechSynthesisVoice | null;
  probeBoundarySupport: (voice: SpeechSynthesisVoice, signal?: AbortSignal) => Promise<boolean>;
};

export class MiniPlayer {
  private root: HTMLDivElement;
  private accessibility: ReturnType<typeof createReadingStatusView>;
  private originalParent: HTMLElement | null = null;
  private title: HTMLSpanElement;
  private playButton: HTMLButtonElement;
  private previousPostButton: HTMLButtonElement;
  private nextPostButton: HTMLButtonElement;
  private skipOcrButton: HTMLButtonElement;
  private header: HTMLDivElement;
  private controls: HTMLDivElement;
  private headerActions: HTMLDivElement;
  private ocrStatus: HTMLDivElement;
  private ocrText: HTMLSpanElement;
  private ocrBar: HTMLDivElement;
  private settingsPanel: HTMLDivElement;
  private settingsBody: HTMLDivElement | null = null;
  private activePage: "playback" | "navigation" | "reading" | "highlighting" = "playback";
  private lastSpeechStatus: SpeechState["status"] = "idle";
  private settings: PostReadingSettings;
  private actions: PlayerActions;
  private cancelMove?: () => void;
  private width = 340;
  private height = 300;
  private position?: {x: number; y: number};
  private closing = false;
  private minimized = false;
  private suppressNextSettingsRender = false;
  private boundarySupport = new Map<string, BoundarySupport>();
  private probingVoices = false;
  private probeAbort: AbortController | null = null;

  constructor(settings: PostReadingSettings, actions: PlayerActions, schedule: ReadingSchedule) {
    this.accessibility = createReadingStatusView(schedule); this.settings = settings;
    this.actions = actions;
    this.root = document.createElement("div");
    this.root.className = "post-reading-player";
    this.root.dataset.visible = "false";
    this.root.dataset.position = settings.playerPosition;
    this.root.dataset.settingsOpen = "false";
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", "Post-reading controls");
    for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup"]) {
      this.root.addEventListener(type, (event) => event.stopPropagation());
    }

    const card = document.createElement("div");
    card.className = "post-reading-box";
    const resizeSide = resizeHandle("post-reading-resize-edge post-reading-resize-edge-side", "Drag to resize width", "x", (event) => this.startResize(event, "x"));
    const resizeBottom = resizeHandle("post-reading-resize-edge post-reading-resize-edge-bottom", "Drag to resize height", "y", (event) => this.startResize(event, "y"));
    const resizeGripLeft = resizeHandle("post-reading-resize-grip post-reading-resize-grip-left", "Drag to resize", "both", (event) => this.startResize(event, "both"), "left");
    const resizeGripRight = resizeHandle("post-reading-resize-grip post-reading-resize-grip-right", "Drag to resize", "both", (event) => this.startResize(event, "both"), "right");
    const shell = document.createElement("div");
    shell.className = "post-reading-shell";
    const header = document.createElement("div");
    header.className = "post-reading-panel-header";
    this.header = header;
    header.addEventListener("pointerdown", (event) => this.startDrag(event));
    const heading = document.createElement("div");
    heading.className = "post-reading-panel-heading";
    const logo = document.createElement("img");
    logo.className = "post-reading-panel-logo";
    logo.src = postReadingAssetUrl("post-reading/post-reading-logo.png");
    logo.alt = "";
    const headingText = document.createElement("div");
    headingText.className = "post-reading-panel-heading-text";
    const headingTitle = document.createElement("strong");
    headingTitle.textContent = "Post-reading";
    this.title = document.createElement("span");
    this.title.className = "post-reading-title";
    this.title.textContent = "Ready";
    headingText.append(headingTitle, this.title);
    heading.append(logo, headingText);

    const controls = document.createElement("div");
    controls.className = "post-reading-controls";
    this.controls = controls;

    const prev = controlButton("Previous post", "prev", actions.onPrevious);
    this.previousPostButton = prev;
    const prevChunk = controlButton("Previous line", "prevChunk", actions.onPreviousChunk);
    this.playButton = controlButton("Play or pause", "play", () => {
      const nextIsSpeaking = this.lastSpeechStatus !== "speaking";
      this.setPlayButtonIcon(nextIsSpeaking);
      actions.onPauseResume();
    });
    const nextChunk = controlButton("Next line", "nextChunk", actions.onNextChunk);
    const next = controlButton("Next post", "next", actions.onNext);
    this.nextPostButton = next;
    this.skipOcrButton = document.createElement("button");
    this.skipOcrButton.type = "button";
    this.skipOcrButton.className = "post-reading-control post-reading-ocr-control";
    this.skipOcrButton.textContent = "OCR";
    this.skipOcrButton.title = "Skip OCR";
    this.skipOcrButton.setAttribute("aria-label", "Skip OCR");
    this.skipOcrButton.disabled = true;
    this.skipOcrButton.addEventListener("click", actions.onSkipOcr);
    const settingsButton = controlButton("Settings", "settings", () => {
      this.settingsPanel.hidden = !this.settingsPanel.hidden;
      this.root.dataset.settingsOpen = String(!this.settingsPanel.hidden);
      if (!this.settingsPanel.hidden && !this.root.dataset.attached) {
        const available = Math.max(120, window.innerHeight - this.root.getBoundingClientRect().top - 16);
        this.height = Math.min(available, Math.max(this.height, 660));
      }
      this.applyFrameLayout();
      if (!this.settingsPanel.hidden) this.renderSettings();
    });
    const minimize = controlButton("Minimize player", "minimize", () => this.close());
    minimize.classList.add("post-reading-close", "post-reading-minimize");
    minimize.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    }, { capture: true });
    const quit = controlButton("Quit reading", "quit", () => {
      actions.onStop();
      this.close();
    });
    quit.classList.add("post-reading-close", "post-reading-quit");
    quit.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.onStop();
      this.close();
    }, { capture: true });

    const ocrProgress = createOcrProgressView();
    this.ocrStatus = ocrProgress.status;
    this.ocrText = ocrProgress.text;
    this.ocrBar = ocrProgress.bar;

    this.settingsPanel = document.createElement("div");
    this.settingsPanel.className = "post-reading-settings";
    this.settingsPanel.hidden = true;

    const headerActions = document.createElement("div");
    headerActions.className = "post-reading-panel-actions";
    this.headerActions = headerActions;
    headerActions.append(settingsButton, minimize, quit);
    header.append(heading, headerActions);
    controls.append(prev, prevChunk, this.playButton, nextChunk, next, this.skipOcrButton);
    shell.append(header, controls, this.accessibility.progress, this.ocrStatus, this.accessibility.live);
    card.append(shell, this.settingsPanel, resizeSide, resizeBottom, resizeGripLeft, resizeGripRight);
    this.root.append(card);
    document.body.appendChild(this.root);
    window.addEventListener("resize", this.onResize);
    this.originalParent = document.body;
    this.renderSettings();
  }

  setBoundarySupport(results: Record<string, BoundarySupport>): void {
    this.boundarySupport = new Map(Object.entries(results));
    this.renderSettings();
  }

  updateState(state: SpeechState): void {
    this.accessibility.speech(state);
    if (!this.minimized && !(this.closing && state.status === "idle" && !state.title)) {
      this.setVisible(Boolean(state.error) || !(state.status === "idle" && !state.title));
    }
    const progress = state.chunkCount > 1 ? ` ${state.chunkIndex}/${state.chunkCount}` : "";
    this.title.textContent = state.error || (state.isPriming
      ? "Preparing selected voice…"
      : state.status === "speaking" && state.hasStarted === false
        ? "Starting playback…"
        : `${state.title || "Post-reading"}${progress}`);
    this.lastSpeechStatus = state.status;
    this.setPlayButtonIcon(state.status === "speaking");
  }

  setPostNavigationAvailability(availability: { previous: boolean; next: boolean }): void {
    // Explicit navigation may scroll and rescan beyond currently mounted posts.
    // Availability is informational only; never turn a discoverable direction
    // into a dead control.
    this.previousPostButton.setAttribute("aria-label", "Previous post");
    this.nextPostButton.setAttribute("aria-label", "Next post");
    this.previousPostButton.disabled = false;
    this.nextPostButton.disabled = false;
    this.previousPostButton.title = availability.previous ? "Previous post" : "Find previous post";
    this.nextPostButton.title = availability.next ? "Next post" : "Find next post";
  }

  setArticleNavigationAvailability(availability: { previous: boolean; next: boolean }): void {
    for (const [button, label, enabled] of [
      [this.previousPostButton, "Previous paragraph", availability.previous],
      [this.nextPostButton, "Next paragraph", availability.next],
    ] as const) {
      button.setAttribute("aria-label", label);
      button.title = label;
      button.disabled = !enabled;
    }
  }

  updateSettings(settings: PostReadingSettings): void {
    this.settings = settings;
    this.root.dataset.position = settings.playerPosition;
    this.applyFrameLayout();
    if (this.suppressNextSettingsRender) {
      this.suppressNextSettingsRender = false;
      return;
    }
    this.renderSettings();
  }

  refreshVoices(): void {
    this.renderSettings();
  }

  setOcrSkipAvailable(available: boolean): void {
    this.skipOcrButton.disabled = !available;
    this.skipOcrButton.dataset.active = String(available);
    this.skipOcrButton.textContent = available ? "Skip OCR" : "OCR";
    this.skipOcrButton.title = available ? "Skip OCR" : "OCR unavailable";
    this.skipOcrButton.setAttribute("aria-label", available ? "Skip OCR" : "OCR unavailable");
  }

  updateOcrStatus(progress: OcrProgress | null): void {
    this.ocrStatus.hidden = !progress;
    const skippableOcrProgress = Boolean(progress
      && /\b(ocr|image)\b/i.test(progress.status)
      && !/\b(quoted|found no|failed|skipped)\b/i.test(progress.status));
    this.setOcrSkipAvailable(skippableOcrProgress);
    const message = updateOcrProgressView(this.ocrText, this.ocrBar, progress);
    this.accessibility.ocr(progress);
    if (!progress) {
      if (this.title.textContent?.startsWith("OCR")) this.title.textContent = "Post-reading";
      return;
    }
    this.title.textContent = `OCR: ${message}`;
    if (!this.minimized && !this.closing) this.setVisible(true);
  }

  show(): void {
    this.closing = false;
    this.minimized = false;
    this.setVisible(true);
    this.applyFrameLayout();
  }

  attachTo(container: HTMLElement): void {
    if (!container.isConnected) return;
    this.root.dataset.attached = "wikiSidebarBottom";
    this.controls.append(this.headerActions);
    container.replaceChildren(this.root);
    this.closing = false;
    this.minimized = false;
    this.setVisible(true);
  }

  detach(): void {
    if (!this.root.dataset.attached) return;
    delete this.root.dataset.attached;
    this.header.append(this.headerActions);
    (this.originalParent || document.body).appendChild(this.root);
    this.applyFrameLayout();
  }

  close(): void {
    this.stopProbe();
    this.settingsPanel.hidden = true;
    this.root.dataset.settingsOpen = "false";
    this.applyFrameLayout();
    this.minimized = true;
    this.cancelMove?.();
    this.root.dataset.visible = "false";
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    this.accessibility.dispose();
    this.stopProbe();
    this.cancelMove?.();
    this.root.remove();
    this.originalParent = null;
  }

  isVisible(): boolean {
    return this.root.dataset.visible === "true" && !this.closing;
  }

  private setVisible(visible: boolean): void {
    const wasVisible = this.root.dataset.visible === "true";
    this.root.dataset.visible = String(visible);
    if (visible && !wasVisible) {
      this.applyFrameLayout();
    }
  }

  private setPlayButtonIcon(isSpeaking: boolean): void {
    this.playButton.innerHTML = isSpeaking ? icon("pause") : icon("play");
    const label = isSpeaking ? "Pause" : "Resume";
    this.playButton.setAttribute("aria-label", label);
    this.playButton.title = label;
  }

  private readonly onResize = () => this.applyFrameLayout();

  applyFrameLayout(): void {
    if (this.root.dataset.attached) return;
    const rail = document.querySelector(".milxdy-overlay-dock-rail")?.getBoundingClientRect();
    const atLeft = rail && rail.width && rail.left < innerWidth / 2;
    const left = atLeft ? rail.right + 16 : 16;
    const limit = rail?.width && !atLeft ? rail.left - 16 : innerWidth - 16;
    const width = Math.max(0, Math.min(this.width, limit - left));
    this.root.style.width = width + "px";
    this.root.style.height = this.settingsPanel.hidden ? "auto" : Math.min(this.height, innerHeight - 32) + "px";
    this.root.style.setProperty("--post-reading-settings-max-height", this.height + "px");
    const height = this.root.offsetHeight || 120;
    const right = limit - width;
    const bottom = innerHeight - height - 16;
    const x = this.position?.x ?? (this.settings.playerPosition.endsWith("left") ? 16 : right);
    const y = this.position?.y ?? (this.settings.playerPosition.startsWith("top") ? 84 : bottom);
    this.root.style.left = Math.max(left, Math.min(x, right)) + "px";
    this.root.style.top = Math.max(16, Math.min(y, bottom)) + "px";
    this.root.style.right = "auto";
  }

  private startDrag(event: PointerEvent): void {
    if ((event.target as Element).closest("button,input,textarea,select,[data-post-reading-resize]")) return;
    this.movePanel(event, "drag");
  }

  private startResize(event: PointerEvent, axis: "both" | "x" | "y"): void {
    this.movePanel(event, axis);
  }

  private nearestPlayerPosition(): PostReadingSettings["playerPosition"] {
    const { x, y, width, height } = this.root.getBoundingClientRect();
    return `${y + height / 2 < innerHeight / 2 ? "top" : "bottom"}-${x + width / 2 < innerWidth / 2 ? "left" : "right"}`;
  }

  private movePanel(event: PointerEvent, axis: "drag" | "both" | "x" | "y"): void {
    if (this.root.dataset.attached || event.button !== 0) return;
    this.cancelMove?.();
    event.preventDefault();
    const box = this.root.getBoundingClientRect();
    const left = event.clientX < box.x + box.width / 2;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      const dx = next.clientX - event.clientX;
      const dy = next.clientY - event.clientY;
      if (axis === "drag") {
        this.position = { x: box.x + dx, y: box.y + dy };
      } else {
        if (axis !== "y") this.width = Math.max(280, Math.min(innerWidth - 32, box.width + (left ? -dx : dx)));
        if (axis !== "x") this.height = Math.max(120, Math.min(innerHeight - 32, box.height + dy));
        this.position = {x: left ? box.right - this.width : box.x, y: box.y};
      }
      this.applyFrameLayout();
    };
    const end = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      this.cancelMove?.();
      if (axis === "drag") this.actions.onSettingsChange({ ...this.settings, playerPosition: this.nearestPlayerPosition() });
    };
    this.cancelMove = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      this.cancelMove = undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  private renderSettings(): void {
    const voices = this.actions.getVoices();
    const isWikiAttached = this.root.dataset.attached === "wikiSidebarBottom";
    const pages = isWikiAttached
      ? (["playback", "navigation", "highlighting"] as const)
      : (["playback", "navigation", "reading", "highlighting"] as const);
    if (!pages.some((page) => page === this.activePage)) {
      this.activePage = pages[0];
    }
    this.settingsPanel.textContent = "";
    this.settingsBody = document.createElement("div");
    this.settingsBody.className = "post-reading-settings-body";
    const tabs = document.createElement("div");
    tabs.className = "post-reading-tabs";
    for (const page of pages) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = isWikiAttached && page === "navigation" ? "Article" : titleCase(page);
      button.dataset.active = String(this.activePage === page);
      button.addEventListener("click", () => {
        this.activePage = page;
        this.renderSettings();
      });
      tabs.append(button);
    }
    this.settingsPanel.append(tabs, this.settingsBody);

    const voiceLanguageOptions = languageFilterOptions(voices);
    const voiceLanguageFilter = voiceLanguageOptions.some((option) => option.value === this.settings.voiceLanguageFilter)
      ? this.settings.voiceLanguageFilter
      : "all";
    const voiceGenderFilter = normalizeVoiceGenderFilter(this.settings.voiceGenderFilter);
    const filteredVoices = filterVoices(voices, voiceLanguageFilter, voiceGenderFilter);
    const sortedVoices = sortVoicesByBoundarySupport(filteredVoices, this.boundarySupport);
    const currentVoice = voices.find((voice) => voice.voiceURI === this.settings.voiceURI) || null;
    const preferredVoice = this.actions.getPreferredVoice();
    const probeVoice = currentVoice || preferredVoice || sortedVoices[0] || null;
    const voiceFilterRow = document.createElement("div");
    voiceFilterRow.className = "post-reading-voice-row";
    const languageLabel = document.createElement("label");
    languageLabel.className = "post-reading-language-filter";
    languageLabel.textContent = "Lang";
    const languageSelect = document.createElement("select");
    languageSelect.title = "Voice language filter";
    for (const option of voiceLanguageOptions) languageSelect.append(new Option(option.label, option.value));
    languageSelect.value = voiceLanguageFilter;
    languageSelect.addEventListener("change", () => {
      this.update({ voiceLanguageFilter: languageSelect.value });
    });
    languageLabel.append(languageSelect);
    const genderLabel = document.createElement("label");
    genderLabel.className = "post-reading-gender-filter";
    genderLabel.textContent = "Gender";
    const genderSelect = document.createElement("select");
    genderSelect.title = "Voice gender filter";
    genderSelect.append(
      new Option("Any", "all"),
      new Option("Female", "female"),
      new Option("Male", "male"),
    );
    genderSelect.value = voiceGenderFilter;
    genderSelect.addEventListener("change", () => {
      this.update({ voiceGenderFilter: normalizeVoiceGenderFilter(genderSelect.value) });
    });
    genderLabel.append(genderSelect);
    const voiceLabel = document.createElement("label");
    voiceLabel.className = "post-reading-voice-select";
    voiceLabel.textContent = "Voice";
    const voiceSelect = document.createElement("select");
    voiceSelect.append(new Option("System default", ""));
    if (currentVoice && !sortedVoices.some((voice) => voice.voiceURI === currentVoice.voiceURI)) {
      voiceSelect.append(new Option(`${currentVoice.name} (${currentVoice.lang})`, currentVoice.voiceURI));
    }
    for (const voice of sortedVoices) {
      const storedSupport = this.boundarySupport.get(voice.voiceURI) ?? "unknown";
      const suffix = storedSupport === "supported"
        ? " - ✓ Synced highlighting"
        : storedSupport === "unsupported"
          ? " - ~ Estimated highlighting"
          : knownVoiceBoundarySupport(voice) === "supported"
            ? " - Likely synced"
            : " - Checks on first use";
      voiceSelect.append(new Option(`${voice.name} (${voice.lang})${suffix}`, voice.voiceURI));
    }
    voiceSelect.value = this.settings.voiceURI || "";
    voiceSelect.addEventListener("change", () => this.update({ voiceURI: voiceSelect.value || null }));
    voiceLabel.append(voiceSelect);
    voiceFilterRow.append(languageLabel, genderLabel, voiceLabel);

    const voiceHint = document.createElement("div");
    voiceHint.className = "post-reading-hint";
    voiceHint.textContent = preferredVoice
      ? `Default: ${preferredVoice.name}`
      : "Default: system voice";
    const engine = selectInput("Engine", this.settings.ttsEngine, [
      ["web-speech", "Browser Web Speech"],
      ["custom-http", "Custom HTTP endpoint"],
    ], (value) => this.update({ ttsEngine: value as PostReadingSettings["ttsEngine"] }));
    const customEndpoint = document.createElement("label");
    customEndpoint.textContent = "Custom endpoint";
    const customEndpointInput = document.createElement("input");
    customEndpointInput.type = "url";
    customEndpointInput.placeholder = "http://localhost:8787/speak";
    customEndpointInput.value = this.settings.customTtsEndpoint || "";
    customEndpointInput.addEventListener("change", () => this.update({ customTtsEndpoint: customEndpointInput.value.trim() || null }));
    customEndpoint.append(customEndpointInput);
    const customTiming = selectInput("Custom timing", this.settings.customTtsTimingMode, [
      ["engine", "Use endpoint boundaries"],
      ["off", "Audio only"],
    ], (value) => this.update({ customTtsTimingMode: value as PostReadingSettings["customTtsTimingMode"] }));
    const customHint = document.createElement("div");
    customHint.className = "post-reading-hint";
    customHint.textContent = "Endpoint response: audioUrl or audioBase64, optional boundaries with charIndex and elapsedTime.";
    const probeButton = document.createElement("button");
    probeButton.type = "button";
    probeButton.className = "post-reading-secondary";
    probeButton.textContent = this.probingVoices ? "Stop rechecking voice" : "Recheck selected voice";
    probeButton.disabled = !this.probingVoices && !probeVoice;
    probeButton.addEventListener("click", () => {
      if (this.probingVoices) this.stopProbe();
      else if (probeVoice) void this.probeVoices([probeVoice]);
    });

    const speedLabel = document.createElement("label");
    speedLabel.textContent = "Speed";
    const speed = document.createElement("input");
    speed.type = "number";
    speed.className = "post-reading-speed-input";
    speed.min = "0.5";
    speed.max = "10";
    speed.step = "1";
    speed.value = String(this.settings.speed);
    speed.inputMode = "decimal";
    speed.addEventListener("input", () => {
      this.update({ speed: normalizeSpeedValue(speed.value) }, { render: false });
    });
    speed.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      adjustSpeedInput(speed, event.key === "ArrowUp" ? 1 : -1);
      this.update({ speed: normalizeSpeedValue(speed.value) }, { render: false });
    });
    speed.addEventListener("wheel", (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, { passive: false });
    speed.addEventListener("change", () => {
      const next = normalizeSpeedValue(speed.value);
      speed.value = next.toFixed(2).replace(/\.00$/, "");
      this.update({ speed: next }, { render: false });
    });
    speedLabel.append(speed);

    const volumeLabel = document.createElement("label");
    volumeLabel.textContent = `Volume: ${Math.round(this.settings.volume * 100)}%`;
    const volume = document.createElement("input");
    volume.type = "range";
    volume.min = "0";
    volume.max = "1";
    volume.step = "0.01";
    volume.value = String(this.settings.volume);
    volume.addEventListener("input", () => {
      const next = Math.min(1, Math.max(0, Number(volume.value) || 0));
      volumeLabel.firstChild!.textContent = `Volume: ${Math.round(next * 100)}%`;
      this.update({ volume: next });
    });
    volumeLabel.append(volume);

    const autoplay = checkbox("Autoplay next post", this.settings.autoplayNext, (checked) => this.update({ autoplayNext: checked }));
    const endDing = checkbox("Ding at end of post", this.settings.endOfTweetDing, (checked) => this.update({ endOfTweetDing: checked }));
    const autoscroll = checkbox("Autoscroll in autoplay", this.settings.autoplayMode === "autoscroll", (checked) => {
      this.update({ autoplayMode: checked ? "autoscroll" : "visible" });
    });
    const wikiAutoScroll = checkbox("Follow current line", this.settings.wikiAutoScroll, (checked) => this.update({ wikiAutoScroll: checked }));
    const skipPromoted = checkbox("Skip promoted posts", this.settings.skipPromotedPosts, (checked) => this.update({ skipPromotedPosts: checked }));
    const quotes = checkbox("Include quoted posts", this.settings.includeQuotes, (checked) => this.update({ includeQuotes: checked }));
    const fullQuotes = checkbox("Fetch full quoted posts from public sources", this.settings.fetchFullQuotes, (checked) => this.update({ fetchFullQuotes: checked }));
    const fullQuoteDisplay = selectInput("Full quote display", this.settings.fullQuoteDisplay, [
      ["hidden", "Hidden"],
      ["expand", "Expand"],
      ["scroll", "Scroll in preview"],
    ], (value) => this.update({ fullQuoteDisplay: value as PostReadingSettings["fullQuoteDisplay"] }));
    const hyperlinks = checkbox("Read hyperlinks", this.settings.includeHyperlinks, (checked) => this.update({ includeHyperlinks: checked }));
    const images = checkbox("Include image descriptions", this.settings.includeImageAltText, (checked) => this.update({ includeImageAltText: checked }));
    const imageOcr = checkbox("Read image text with OCR", this.settings.includeImageOcr, (checked) => this.update({ includeImageOcr: checked }));
    const links = checkbox("Include link previews", this.settings.includeLinkPreviews, (checked) => this.update({ includeLinkPreviews: checked }));
    const expand = checkbox('Expand "Show more"', this.settings.expandShowMore, (checked) => this.update({ expandShowMore: checked }));
    const keyNextTweet = keybindInput("Next post", this.settings.keyNextTweet, (value) => this.update({ keyNextTweet: value }));
    const keyPreviousTweet = keybindInput("Previous post", this.settings.keyPreviousTweet, (value) => this.update({ keyPreviousTweet: value }));
    const keyNextChunk = keybindInput("Next line", this.settings.keyNextChunk, (value) => this.update({ keyNextChunk: value }));
    const keyPreviousChunk = keybindInput("Previous line", this.settings.keyPreviousChunk, (value) => this.update({ keyPreviousChunk: value }));
    const keySkipOcr = keybindInput("Skip OCR", this.settings.keySkipOcr, (value) => this.update({ keySkipOcr: value }));
    const keyPlayPause = keybindInput("Play / pause", this.settings.keyPlayPause, (value) => this.update({ keyPlayPause: value }));
    const body = this.settingsBody;
    if (!body) return;

    if (this.activePage === "playback") {
      body.append(engine);
      if (this.settings.ttsEngine === "custom-http") {
        body.append(customEndpoint, customTiming, customHint);
      } else {
        body.append(voiceFilterRow, voiceHint, probeButton);
      }
      body.append(speedLabel, volumeLabel, keyPlayPause, keyNextChunk, keyPreviousChunk);
      if (!isWikiAttached) body.append(keySkipOcr);
    } else if (this.activePage === "navigation") {
      if (isWikiAttached) {
        body.append(wikiAutoScroll, keyNextChunk, keyPreviousChunk);
      } else {
        body.append(autoplay, autoscroll, endDing, skipPromoted, keyNextTweet, keyPreviousTweet);
      }
    } else if (this.activePage === "reading") {
      body.append(quotes, fullQuotes, fullQuoteDisplay, hyperlinks, images, imageOcr, links, expand);
    } else if (this.activePage === "highlighting") {
      const activeTweet = checkbox("Highlight active tweet", this.settings.activeTweetHighlight, (checked) => this.update({ activeTweetHighlight: checked }));
      const bodyMode = selectInput("Body text", this.settings.bodyHighlightMode, [
        ["off", "Off"],
        ["word", "Current word"],
        ["smooth", "Smooth character fill"],
      ], (value) => this.update({ bodyHighlightMode: value as PostReadingSettings["bodyHighlightMode"] }));
      if (!isWikiAttached) body.append(activeTweet);
      body.append(bodyMode, readingMotionDisclosure());
    }
  }

  private update(partial: Partial<PostReadingSettings>, options: { render?: boolean } = {}): void {
    this.settings = { ...this.settings, ...partial };
    this.suppressNextSettingsRender = options.render === false;
    this.actions.onSettingsChange(this.settings);
  }

  private async probeVoices(voices: SpeechSynthesisVoice[]): Promise<void> {
    if (this.probingVoices) return;
    this.probingVoices = true;
    this.probeAbort = new AbortController();
    const signal = this.probeAbort.signal;
    this.renderSettings();
    try {
      for (const voice of voices) {
        if (signal.aborted) break;
        const supported = await this.actions.probeBoundarySupport(voice, signal);
        if (signal.aborted) break;
        this.boundarySupport.set(voice.voiceURI, supported ? "supported" : "unsupported");
        this.actions.onBoundarySupportChange(Object.fromEntries(this.boundarySupport));
        this.renderSettings();
      }
    } finally {
      this.probingVoices = false;
      this.probeAbort = null;
      this.renderSettings();
    }
  }

  private stopProbe(): void {
    this.probeAbort?.abort();
  }
}

function sortVoicesByBoundarySupport(
  voices: SpeechSynthesisVoice[],
  boundarySupport: Map<string, BoundarySupport>,
): SpeechSynthesisVoice[] {
  return [...voices].sort((left, right) => {
    const leftRank = supportRank(boundarySupport.get(left.voiceURI) ?? "unknown");
    const rightRank = supportRank(boundarySupport.get(right.voiceURI) ?? "unknown");
    if (leftRank !== rightRank) return leftRank - rightRank;
    const leftEnglish = /^en[-_]?/i.test(left.lang) ? 0 : 1;
    const rightEnglish = /^en[-_]?/i.test(right.lang) ? 0 : 1;
    if (leftEnglish !== rightEnglish) return leftEnglish - rightEnglish;
    return left.name.localeCompare(right.name);
  });
}

function supportRank(value: BoundarySupport): number {
  if (value === "supported") return 0;
  if (value === "unknown") return 1;
  return 2;
}

function languageFilterOptions(voices: SpeechSynthesisVoice[]): Array<{ value: string; label: string }> {
  const languages = Array.from(new Set(voices.map((voice) => languageFilterValue(voice.lang)).filter(Boolean))).sort();
  return [
    { value: "all", label: "ALL" },
    ...languages.map((language) => ({ value: language, label: language.toUpperCase() })),
  ];
}

function filterVoicesByLanguage(voices: SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice[] {
  if (!language || language === "all") return voices;
  return voices.filter((voice) => languageFilterValue(voice.lang) === language);
}

function filterVoices(voices: SpeechSynthesisVoice[], language: string, gender: VoiceGenderFilter): SpeechSynthesisVoice[] {
  return filterVoicesByGender(filterVoicesByLanguage(voices, language), gender);
}

function filterVoicesByGender(voices: SpeechSynthesisVoice[], gender: VoiceGenderFilter): SpeechSynthesisVoice[] {
  if (gender === "all") return voices;
  return voices.filter((voice) => inferVoiceGender(voice) === gender);
}

function normalizeVoiceGenderFilter(value: string): VoiceGenderFilter {
  return value === "female" || value === "male" ? value : "all";
}

function inferVoiceGender(voice: SpeechSynthesisVoice): Exclude<VoiceGenderFilter, "all"> | "unknown" {
  const name = voice.name.toLowerCase();
  if (/\b(female|woman|girl|zira|susan|samantha|victoria|karen|moira|tessa|veena|fiona|serena|amelie|anna|paulina|luciana|joana|monica|mei-jia|ting-ting|yuna|kyoko|o-ren|sabina|helena|laura|alice|audrey)\b/i.test(name)) {
    return "female";
  }
  if (/\b(male|man|boy|david|mark|daniel|alex|fred|tom|thomas|jorge|juan|diego|lekha|rishi|damayanti|nicolas|xander|oliver|arthur|albert)\b/i.test(name)) {
    return "male";
  }
  return "unknown";
}

function voicesForProbe(primary: SpeechSynthesisVoice | null, voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const ordered = primary ? [primary, ...voices] : voices;
  const seen = new Set<string>();
  return ordered.filter((voice) => {
    if (seen.has(voice.voiceURI)) return false;
    seen.add(voice.voiceURI);
    return true;
  });
}

function languageFilterValue(language: string): string {
  return (language || "").split(/[-_]/)[0]?.trim().toLowerCase().slice(0, 3) || "";
}

function selectInput(labelText: string, value: string, options: Array<[string, string]>, onChange: (value: string) => void): HTMLLabelElement {
  const label = document.createElement("label");
  label.textContent = labelText;
  const select = document.createElement("select");
  for (const [optionValue, optionLabel] of options) select.append(new Option(optionLabel, optionValue));
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  label.append(select);
  return label;
}

function titleCase(value: string): string {
  return value[0].toUpperCase() + value.slice(1);
}

function keybindInput(label: string, value: string, onChange: (value: string) => void): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.textContent = label;
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  input.placeholder = "Ctrl+Alt+ArrowDown";
  input.addEventListener("keydown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const next = eventToKeybind(event);
    if (!next) return;
    input.value = next;
    onChange(next);
  });
  input.addEventListener("change", () => {
    if (input.value.trim()) onChange(input.value.trim());
  });
  wrapper.append(input);
  return wrapper;
}

function eventToKeybind(event: KeyboardEvent): string | null {
  const key = normalizeKey(event.key);
  if (!key) return null;
  const parts = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

function normalizeKey(key: string): string | null {
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return null;
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

function controlButton(label: string, iconName: Parameters<typeof icon>[0], onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "post-reading-control";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = icon(iconName);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}

function normalizeSpeedValue(value: string): number {
  return Math.min(10, Math.max(0.5, Number(value) || 1));
}

function adjustSpeedInput(input: HTMLInputElement, direction: 1 | -1): void {
  const current = normalizeSpeedValue(input.value);
  const next = normalizeSpeedValue(String(current + direction));
  input.value = next.toFixed(2).replace(/\.00$/, "");
}

function resizeHandle(
  className: string,
  title: string,
  axis: "both" | "x" | "y",
  onPointerDown: (event: PointerEvent) => void,
  side?: "left" | "right",
): HTMLDivElement {
  const handle = document.createElement("div");
  handle.className = className;
  handle.dataset.postReadingResize = "true";
  handle.dataset.resizeAxis = axis;
  if (side) handle.dataset.resizeSide = side;
  handle.title = title;
  handle.addEventListener("pointerdown", onPointerDown);
  return handle;
}

function checkbox(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.className = "post-reading-checkbox";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const text = document.createElement("span");
  text.textContent = label;
  wrapper.append(input, text);
  return wrapper;
}
