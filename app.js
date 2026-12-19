(async () => {
  "use strict";

  let WIDTH = 960;
  let HEIGHT = 540;
  const MAX_HISTORY = 40;
  const AUTOSAVE_KEY = "animatix-studio-autosave-v1";
  const PROJECT_ID_KEY = "animatix-studio-project-id-v1";
  const PROJECTS_TABLE = "animation_projects";
  const PREFERENCES_KEY = "animatix-studio-preferences-v1";
  const config = window.APP_CONFIG || {};
  const supabaseUrl = config.SUPABASE_URL || config.supabaseUrl;
  const publishableKey = config.PUBLISHABLE_KEY || config.publishableKey;
  let supabaseClient = null;
  let currentUser = null;
  let autosaveReady = false;
  let autosaveLoadError = null;
  let restoredFromLegacy = false;
  const projectId = getProjectId();
  const PREFERENCES_DEFAULTS = {
    autoSave: true, theme: "dark", showGrid: true, snapToGrid: false, canvasSize: "960x540",
    language: "en", drawLock: false, cursorPreview: true, pressure: false, restoreTool: false,
    fps: 12, frameDuration: 83, playbackMode: "once", loop: false, onionEnabled: true,
    onionOpacity: 20, onionPrevious: 1, onionFuture: 0, onionTint: "#ff6f91",
    onionNextTint: "#6d9cff", smoothing: 20, lowPerformance: false,
    renderQuality: "high", hardwareAcceleration: true, uiScale: 1, largeButtons: false,
    colorblind: false, drawShortcut: "d"
  };
  function readPreferences() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "{}");
      return { ...PREFERENCES_DEFAULTS, ...saved };
    } catch (error) {
      console.warn("Could not restore Animatix preferences.", error);
      return { ...PREFERENCES_DEFAULTS };
    }
  }
  const preferences = readPreferences();
  const drawingCanvas = document.querySelector("#drawing-canvas");
  const onionCanvas = document.querySelector("#onion-canvas");
  const drawingContext = drawingCanvas.getContext("2d");
  const onionContext = onionCanvas.getContext("2d");
  const track = document.querySelector("#frame-track");
  const timeTrack = document.querySelector("#time-track");
  const timeRuler = document.querySelector("#time-ruler");
  const timeViewContent = document.querySelector("#time-view-content");
  const timelineScroll = document.querySelector("#timeline-scroll");
  const timelinePlayhead = document.querySelector("#timeline-playhead");
  const hint = document.querySelector("#canvas-hint");
  const brushSizeInput = document.querySelector("#brush-size");
  const brushColorInput = document.querySelector("#brush-color");
  const fpsInput = document.querySelector("#fps-input");
  const restoredProject = await readAutosave();
  const savedCanvasSize = typeof preferences.canvasSize === "string" ? preferences.canvasSize.split("x").map(Number) : [];
  WIDTH = Number(restoredProject?.width) || savedCanvasSize[0] || WIDTH;
  HEIGHT = Number(restoredProject?.height) || savedCanvasSize[1] || HEIGHT;
  const frames = restoredProject
    ? restoredProject.frames.map((image, index) => {
      const metadata = restoredProject.frameData?.[index] || {};
      return {
        image,
        history: [image],
        historyIndex: 0,
        name: typeof metadata.name === "string" ? metadata.name : `Frame ${String(index + 1).padStart(2, "0")}`,
        duration: Number(metadata.duration) || Number(preferences.frameDuration) || 1000 / (Number(restoredProject.fps) || 12),
        group: typeof metadata.group === "string" ? metadata.group : "",
        tag: typeof metadata.tag === "string" ? metadata.tag : ""
      };
    })
    : [{ image: null, history: [], historyIndex: -1, name: "Frame 01", duration: Number(preferences.frameDuration) || 1000 / Number(preferences.fps), group: "", tag: "" }];
  let activeFrame = 0;
  let selectedFrames = new Set([0]);
  let contextFrame = 0;
  let tool = "brush";
  let brushSize = Number(brushSizeInput.value);
  let brushColor = brushColorInput.value;
  let brushOpacity = 1;
  let colorOpacity = 1;
  let brushFlow = 1;
  let brushHardness = 0.7;
  let brushSmoothing = 0.2;
  let stabilizer = false;
  let onionSkin = Boolean(preferences.onionEnabled);
  let drawLock = Boolean(preferences.drawLock);
  let loopPlayback = Boolean(preferences.loop || preferences.playbackMode === "loop");
  let timelineView = "time";
  let playheadOffset = null;
  let cursorVisible = Boolean(preferences.cursorPreview);
  let pointerPressure = 0.5;
  let lastPointerPosition = null;
  let onionRenderVersion = 0;
  let activeRenderVersion = 0;
  const timelineScale = 540;
  let zoom = 1;
  let zoomToFit = true;
  let pan = { x: 0, y: 0 };
  let panStart = null;
  let drawing = false;
  let lastPoint = null;
  let strokeStart = null;
  let strokeSnapshot = null;
  let playing = false;
  let playbackTimer = null;
  let toastTimer = null;
  let autosaveTimer = null;
  let dragIndex = null;
  const recentColors = [];
  const favoriteColors = new Set();
  let savedBrushPreset = null;

  if (restoredProject) {
    document.querySelector("#project-name").textContent = restoredProject.name || "Untitled animation";
    fpsInput.value = String(Math.max(1, Math.min(24, Number(restoredProject.fps) || 12)));
    document.querySelector("#save-status-label").textContent = autosaveLoadError
      ? "Restored local backup"
      : (restoredFromLegacy ? "Restored migrated draft" : "Restored from Supabase");
  } else if (autosaveLoadError) {
    document.querySelector("#save-status-label").textContent = "Supabase unavailable";
  } else if (!currentUser) {
    document.querySelector("#save-status-label").textContent = "Sign in to save";
  } else {
    document.querySelector("#save-status-label").textContent = "No saved project";
  }
  document.querySelector("#fps-input").value = String(Math.max(1, Math.min(24, Number(restoredProject?.fps) || Number(preferences.fps) || 12)));
  document.querySelector("#brush-smoothing").value = String(preferences.smoothing);
  document.querySelector("#onion-opacity").value = String(preferences.onionOpacity);
  document.querySelector("#onion-previous").value = String(preferences.onionPrevious);
  document.querySelector("#onion-next").value = String(preferences.onionFuture);
  document.querySelector("#onion-tint").value = preferences.onionTint;
  document.querySelector("#onion-next-tint").value = preferences.onionNextTint;
  document.querySelector("#onion-toggle").setAttribute("aria-pressed", String(onionSkin));
  brushSmoothing = Number(preferences.smoothing) / 100;
  applyPreferencesToControls();
  applyPreferenceAppearance();

  for (const canvas of [drawingCanvas, onionCanvas]) {
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
  }
  document.querySelector("#canvas-wrap").style.width = `${WIDTH}px`;
  document.querySelector("#canvas-wrap").style.height = `${HEIGHT}px`;
  document.querySelector(".canvas-caption > span:last-child").textContent = `${WIDTH} × ${HEIGHT} px · ${WIDTH / HEIGHT === 16 / 9 ? "16:9" : "Custom"}`;
  drawingContext.lineCap = "round";
  drawingContext.lineJoin = "round";
  drawingContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
  onionContext.lineCap = "round";
  onionContext.lineJoin = "round";
  onionContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
  saveHistory(frames[0]);
  renderTimeline();
  renderActiveFrame();

  function persistPreferences() {
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    } catch (error) {
      console.error("Could not save Animatix preferences.", error);
      showToast("Settings could not be saved in this browser.");
    }
    if (supabaseClient && currentUser) {
      supabaseClient
        .from("user_settings")
        .upsert({
          user_id: currentUser.id,
          preferences,
          updated_at: new Date().toISOString()
        }, { onConflict: "user_id" })
        .then(({ error }) => {
          if (error) console.error("Could not save Animatix preferences to Supabase.", error);
        });
    }
  }

  function updateProfileButton() {
    const button = document.querySelector("#profile-button");
    if (!button) return;
    if (currentUser) {
      const name = currentUser.user_metadata?.display_name || currentUser.email || "A";
      button.textContent = name.trim().charAt(0).toUpperCase();
      button.title = currentUser.email || "Account";
      button.setAttribute("aria-label", `Account: ${currentUser.email || "signed in"}`);
    } else {
      button.textContent = "A";
      button.title = "Sign in";
      button.setAttribute("aria-label", "Sign in to your account");
    }
  }

  let authMode = "signin";

  function setAuthMode(mode) {
    authMode = mode;
    const isSignUp = mode === "signup";
    document.querySelector("#auth-signin-tab").classList.toggle("active", !isSignUp);
    document.querySelector("#auth-signup-tab").classList.toggle("active", isSignUp);
    document.querySelector("#auth-title").textContent = isSignUp ? "Create account" : (currentUser ? "Your account" : "Sign in");
    document.querySelector("#auth-submit").textContent = isSignUp ? "Create account" : "Sign in";
    document.querySelector("#auth-password").autocomplete = isSignUp ? "new-password" : "current-password";
    document.querySelector("#auth-signout").hidden = !currentUser;
  }

  document.querySelector("#profile-button").addEventListener("click", () => {
    setAuthMode(currentUser ? "signin" : "signin");
    document.querySelector("#auth-message").textContent = currentUser
      ? `Signed in as ${currentUser.email || "your account"}`
      : "";
    document.querySelector("#auth-dialog").showModal();
  });
  document.querySelector("#close-auth").addEventListener("click", () => document.querySelector("#auth-dialog").close());
  document.querySelector("#auth-signin-tab").addEventListener("click", () => setAuthMode("signin"));
  document.querySelector("#auth-signup-tab").addEventListener("click", () => setAuthMode("signup"));
  document.querySelector("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = document.querySelector("#auth-email").value.trim();
    const password = document.querySelector("#auth-password").value;
    const message = document.querySelector("#auth-message");
    const submit = document.querySelector("#auth-submit");
    submit.disabled = true;
    message.textContent = "Please wait…";

    try {
      if (authMode === "signup") {
        const { data, error } = await supabaseClient.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.session) {
          message.textContent = "Check your email to confirm your account.";
          return;
        }
      } else {
        const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
      document.querySelector("#auth-dialog").close();
      window.location.reload();
    } catch (error) {
      message.textContent = error.message || "Authentication failed.";
    } finally {
      submit.disabled = false;
    }
  });
  document.querySelector("#auth-signout").addEventListener("click", async () => {
    await supabaseClient.auth.signOut();
    document.querySelector("#auth-dialog").close();
    window.location.reload();
  });
  updateProfileButton();

  function applyPreferencesToControls() {
    const values = {
      "#setting-autosave": preferences.autoSave,
      "#setting-theme": preferences.theme,
      "#setting-grid": preferences.showGrid,
      "#setting-snap": preferences.snapToGrid,
      "#setting-canvas-size": preferences.canvasSize,
      "#setting-language": preferences.language,
      "#setting-draw-lock": preferences.drawLock,
      "#setting-cursor-preview": preferences.cursorPreview,
      "#setting-pressure": preferences.pressure,
      "#setting-last-tool": preferences.restoreTool,
      "#setting-fps": String(preferences.fps),
      "#setting-duration": preferences.frameDuration,
      "#setting-playback": preferences.playbackMode,
      "#setting-loop": loopPlayback,
      "#setting-low-performance": preferences.lowPerformance,
      "#setting-render-quality": preferences.renderQuality,
      "#setting-hardware-acceleration": preferences.hardwareAcceleration,
      "#setting-ui-scale": String(preferences.uiScale),
      "#setting-large-buttons": preferences.largeButtons,
      "#setting-colorblind": preferences.colorblind,
      "#setting-draw-shortcut": String(preferences.drawShortcut || "d").toUpperCase(),
      "#setting-smoothing": document.querySelector("#brush-smoothing").value,
      "#setting-onion-opacity": document.querySelector("#onion-opacity").value,
      "#setting-onion-previous": document.querySelector("#onion-previous").value,
      "#setting-onion-future": document.querySelector("#onion-next").value,
      "#setting-onion-tint": document.querySelector("#onion-tint").value,
      "#setting-onion-next-tint": document.querySelector("#onion-next-tint").value
    };
    for (const [selector, value] of Object.entries(values)) {
      const input = document.querySelector(selector);
      if (input) input[input.type === "checkbox" ? "checked" : "value"] = value;
    }
    document.querySelector("#loop-button").setAttribute("aria-pressed", String(loopPlayback));
    document.querySelector("#loop-button").setAttribute("aria-label", `Loop playback ${loopPlayback ? "on" : "off"}`);
    document.querySelector("#loop-button").title = `Loop ${loopPlayback ? "on" : "off"}`;
    document.querySelector("#draw-lock-button")?.setAttribute("aria-pressed", String(drawLock));
    document.querySelector("#draw-lock-button")?.classList.toggle("active", drawLock);
    const drawShortcut = String(preferences.drawShortcut || "d").toUpperCase();
    document.querySelector("#draw-lock-button").title = `Draw Lock Mode (${drawShortcut})`;
    document.querySelector("#draw-lock-button span").textContent = drawShortcut;
    document.querySelector("#draw-lock-shortcut-label").textContent = drawShortcut;
  }

  function applyPreferenceAppearance() {
    document.body.classList.toggle("light-mode", preferences.theme === "light");
    document.body.classList.toggle("show-grid", preferences.showGrid);
    document.body.classList.toggle("low-performance", preferences.lowPerformance);
    document.body.classList.toggle("large-buttons", preferences.largeButtons);
    document.body.classList.toggle("colorblind-mode", preferences.colorblind);
    document.body.classList.toggle("hardware-accelerated", preferences.hardwareAcceleration);
    document.documentElement.style.zoom = String(preferences.uiScale || 1);
  }

  function saveHistory(frame) {
    const snapshot = frame.image;
    if (frame.history[frame.historyIndex] === snapshot) return;
    frame.history = frame.history.slice(0, frame.historyIndex + 1);
    frame.history.push(snapshot);
    if (frame.history.length > MAX_HISTORY) frame.history.shift();
    frame.historyIndex = frame.history.length - 1;
  }

  function getProjectId() {
    let id = localStorage.getItem(PROJECT_ID_KEY);
    if (!id) {
      id = window.crypto?.randomUUID?.() || `animatix-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(PROJECT_ID_KEY, id);
    }
    return id;
  }

  function isValidProject(project) {
    return Boolean(project && project.format === "animatix-studio" && project.version === 1 &&
      Array.isArray(project.frames) && project.frames.length > 0 && project.frames.length <= 500 &&
      project.frames.every((image) => image === null ||
        (typeof image === "string" && image.startsWith("data:image/png;base64,"))));
  }

  async function validateProjectImages(project) {
    for (const [index, image] of project.frames.entries()) {
      if (!image) continue;
      try {
        await loadImage(image);
      } catch {
        throw new Error(`Frame ${index + 1} contains an invalid image.`);
      }
    }
  }

  async function readLegacyAutosave() {
    try {
      const value = localStorage.getItem(AUTOSAVE_KEY);
      if (!value) return null;
      const project = JSON.parse(value);
      if (!isValidProject(project)) return null;
      await validateProjectImages(project);
      return project;
    } catch (error) {
      console.warn("Could not read the previous local Animatix draft.", error);
      return null;
    }
  }

  async function readAutosave() {
    try {
      if (!supabaseClient) {
        if (!window.supabase?.createClient || !supabaseUrl || !publishableKey) {
          throw new Error("Supabase configuration or client library is missing.");
        }
        supabaseClient = window.supabase.createClient(supabaseUrl, publishableKey);
      }
      const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
      if (sessionError) throw sessionError;
      if (!sessionData.session) {
        autosaveReady = false;
        currentUser = null;
        document.querySelector("#save-status-label").textContent = "Sign in to save";
        return await readLegacyAutosave();
      }
      currentUser = sessionData.session.user;

      const { data: settingsRow, error: settingsError } = await supabaseClient
        .from("user_settings")
        .select("preferences")
        .eq("user_id", currentUser.id)
        .maybeSingle();
      if (settingsError) throw settingsError;
      if (settingsRow?.preferences) Object.assign(preferences, settingsRow.preferences);
      updateProfileButton();

      const { data, error } = await supabaseClient
        .from(PROJECTS_TABLE)
        .select("project")
        .eq("id", projectId)
        .maybeSingle();
      if (error) throw error;
      autosaveReady = true;
      if (data) {
        if (!isValidProject(data.project)) throw new Error("The saved project in Supabase has an invalid format.");
        await validateProjectImages(data.project);
        return data.project;
      }

      const legacyProject = await readLegacyAutosave();
      if (!legacyProject) return null;
      const { error: migrationError } = await supabaseClient
        .from(PROJECTS_TABLE)
        .upsert({ id: projectId, user_id: currentUser.id, project: legacyProject, updated_at: new Date().toISOString() }, { onConflict: "id" });
      if (migrationError) throw migrationError;
      restoredFromLegacy = true;
      return legacyProject;
    } catch (error) {
      autosaveReady = false;
      autosaveLoadError = error;
      console.error("Could not load the Animatix project from Supabase.", error);
      return await readLegacyAutosave();
    }
  }

  function scheduleAutosave() {
    if (!preferences.autoSave) {
      document.querySelector("#save-status-label").textContent = "Auto-save off";
      return;
    }
    const status = document.querySelector("#save-status");
    if (!status) return;
    if (!autosaveReady) {
      status.classList.remove("saving", "saved");
      document.querySelector("#save-status-label").textContent = "Supabase unavailable";
      return;
    }
    status.classList.remove("saved");
    status.classList.add("saving");
    document.querySelector("#save-status-label").textContent = "Saving…";
    window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(async () => {
      if (!preferences.autoSave) return;
      if (!currentUser) {
        document.querySelector("#save-status-label").textContent = "Sign in to save";
        return;
      }
      try {
        const project = {
          format: "animatix-studio",
          version: 1,
          name: document.querySelector("#project-name").textContent.trim() || "Untitled animation",
          width: WIDTH,
          height: HEIGHT,
          fps: Number(fpsInput.value) || 12,
          frames: frames.map((frame) => frame.image),
          frameData: frames.map(({ name, duration, group, tag }) => ({ name, duration, group, tag }))
        };
        const { error } = await supabaseClient
          .from(PROJECTS_TABLE)
          .upsert({ id: projectId, user_id: currentUser.id, project, updated_at: new Date().toISOString() }, { onConflict: "id" });
        if (error) throw error;
        status.classList.remove("saving");
        status.classList.add("saved");
        document.querySelector("#save-status-label").textContent = "Saved to Supabase";
      } catch (error) {
        status.classList.remove("saving", "saved");
        document.querySelector("#save-status-label").textContent = "Supabase save failed";
        showToast("Supabase save failed. Export your project to keep a copy.");
        console.error("Could not save the Animatix project to Supabase.", error);
      }
    }, 350);
  }

  function loadImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not load this frame image."));
      image.src = source;
    });
  }

  async function drawSnapshot(context, snapshot, renderVersion = null) {
    context.clearRect(0, 0, WIDTH, HEIGHT);
    if (!snapshot) return;
    const image = await loadImage(snapshot);
    if (renderVersion !== null && renderVersion !== activeRenderVersion) return;
    context.drawImage(image, 0, 0, WIDTH, HEIGHT);
  }

  async function renderActiveFrame() {
    playheadOffset = null;
    const renderVersion = ++activeRenderVersion;
    const frame = frames[activeFrame];
    await drawSnapshot(drawingContext, frame.image, renderVersion);
    if (renderVersion !== activeRenderVersion) return;
    await updateOnion();
    if (renderVersion !== activeRenderVersion) return;
    hint.classList.toggle("hidden", Boolean(frame.image));
    document.querySelector("#canvas-frame-label").textContent = frame.name.toUpperCase();
    document.querySelector("#undo-button").disabled = frame.historyIndex <= 0;
    document.querySelector("#redo-button").disabled = frame.historyIndex >= frame.history.length - 1;
    renderTimeline();
  }

  function getTimelineWidth(frame) {
    return Math.max(24, frame.duration * timelineScale / 1000);
  }

  function updatePlayheadPosition() {
    let offset = playheadOffset;
    if (offset === null) {
      offset = 0;
      for (let index = 0; index < activeFrame; index += 1) offset += getTimelineWidth(frames[index]);
    }
    timelinePlayhead.style.left = `${offset}px`;
    timelinePlayhead.setAttribute("aria-valuenow", (offset / timelineScale).toFixed(1));
    timelinePlayhead.setAttribute("aria-valuemax", (frames.reduce((sum, frame) => sum + frame.duration, 0) / 1000).toFixed(1));
  }

  function renderTimeRuler(totalDuration, contentWidth) {
    timeRuler.replaceChildren();
    timeRuler.style.width = `${contentWidth}px`;
    for (let tick = 0; tick * 100 <= totalDuration; tick += 1) {
      const mark = document.createElement("span");
      mark.className = `time-ruler-tick${tick % 10 === 0 ? " major" : ""}`;
      mark.style.left = `${tick * timelineScale / 10}px`;
      const label = document.createElement("span");
      label.textContent = `${(tick / 10).toFixed(1)}s`;
      mark.append(label);
      timeRuler.append(mark);
    }
  }

  function renderTimeTrack() {
    timeTrack.replaceChildren();
    let totalWidth = 0;
    let elapsed = 0;
    const totalDuration = frames.reduce((sum, frame) => sum + frame.duration, 0);
    frames.forEach((frame, index) => {
      const segment = document.createElement("div");
      segment.className = `time-frame${index === activeFrame ? " selected" : ""}`;
      segment.style.flexBasis = `${getTimelineWidth(frame)}px`;
      segment.title = `Frame ${index + 1} · ${(elapsed / 1000).toFixed(1)}s · ${(frame.duration / 1000).toFixed(2)}s`;
      const thumbnail = document.createElement("canvas");
      thumbnail.className = "time-frame-thumbnail";
      thumbnail.width = 96;
      thumbnail.height = 54;
      if (frame.image) {
        const image = new Image();
        image.onload = () => thumbnail.getContext("2d").drawImage(image, 0, 0, thumbnail.width, thumbnail.height);
        image.src = frame.image;
      }
      const number = document.createElement("span");
      number.className = "time-frame-number";
      number.textContent = `F${String(index + 1).padStart(2, "0")}`;
      const timestamp = document.createElement("span");
      timestamp.className = "time-frame-timestamp";
      timestamp.textContent = `${(elapsed / 1000).toFixed(1)}s`;
      const duration = document.createElement("span");
      duration.className = "time-frame-duration";
      duration.textContent = `${Math.round(frame.duration)} ms`;
      segment.append(thumbnail, number, timestamp, duration);
      const edge = document.createElement("button");
      edge.type = "button";
      edge.className = "time-frame-edge";
      edge.setAttribute("aria-label", `Adjust duration of frame ${index + 1}`);
      edge.title = "Drag to change frame duration";
      segment.append(edge);
      segment.addEventListener("click", (event) => {
        if (event.target.closest(".time-frame-edge")) return;
        selectFrame(index, event.shiftKey || event.metaKey || event.ctrlKey);
      });
      edge.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (playing) return;
        const startX = event.clientX;
        const startDuration = frame.duration;
        edge.setPointerCapture(event.pointerId);
        const resize = (moveEvent) => {
          frame.duration = Math.max(20, Math.min(10000, startDuration + (moveEvent.clientX - startX) * 1000 / timelineScale));
          segment.style.flexBasis = `${getTimelineWidth(frame)}px`;
          duration.textContent = `${Math.round(frame.duration)} ms`;
          const currentTotalWidth = frames.reduce((sum, item) => sum + getTimelineWidth(item), 0);
          const currentContentWidth = Math.max(currentTotalWidth + 18, timelineScroll.clientWidth);
          timeTrack.style.width = `${currentTotalWidth}px`;
          timeViewContent.style.width = `${currentContentWidth}px`;
          renderTimeRuler(frames.reduce((sum, item) => sum + item.duration, 0), currentContentWidth);
          updateTimelineSummary();
          updatePlayheadPosition();
        };
        const finish = () => {
          edge.removeEventListener("pointermove", resize);
          edge.removeEventListener("pointerup", finish);
          edge.removeEventListener("pointercancel", finish);
          renderTimeline();
        };
        edge.addEventListener("pointermove", resize);
        edge.addEventListener("pointerup", finish);
        edge.addEventListener("pointercancel", finish);
      });
      timeTrack.append(segment);
      totalWidth += getTimelineWidth(frame);
      elapsed += frame.duration;
    });
    const contentWidth = Math.max(totalWidth + 18, timelineScroll.clientWidth);
    timeViewContent.style.width = `${contentWidth}px`;
    timeTrack.style.width = `${Math.max(totalWidth, 1)}px`;
    renderTimeRuler(totalDuration, contentWidth);
    updateTimelineSummary();
    updatePlayheadPosition();
  }

  function updateTimelineSummary() {
    const total = frames.reduce((sum, frame) => sum + frame.duration, 0);
    document.querySelector("#animation-length").textContent = `${(total / 1000).toFixed(1)} s total`;
  }

  function setTimelineView(view) {
    timelineView = view;
    document.querySelector("#time-view-content").hidden = view !== "time";
    document.querySelector("#frames-viewport").hidden = view !== "frames";
    document.querySelectorAll(".timeline-view-button").forEach((button) => {
      const selected = button.dataset.view === view;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  }

  async function scrubTimeline(clientX) {
    const x = Math.max(0, clientX - timeViewContent.getBoundingClientRect().left);
    const totalWidth = frames.reduce((sum, frame) => sum + getTimelineWidth(frame), 0);
    playheadOffset = Math.min(x, totalWidth);
    let offset = 0;
    let index = frames.length - 1;
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
      const width = getTimelineWidth(frames[frameIndex]);
      if (x < offset + width) {
        index = frameIndex;
        break;
      }
      offset += width;
    }
    activeFrame = index;
    selectedFrames = new Set([index]);
    timeTrack.querySelectorAll(".time-frame").forEach((segment, segmentIndex) => segment.classList.toggle("selected", segmentIndex === index));
    track.querySelectorAll(".frame-card").forEach((card, cardIndex) => {
      card.classList.toggle("selected", cardIndex === index);
      card.classList.toggle("multi-selected", cardIndex === index);
    });
    updatePlayheadPosition();
    const frame = frames[index];
    const renderVersion = ++activeRenderVersion;
    await drawSnapshot(drawingContext, frame.image, renderVersion);
    if (renderVersion !== activeRenderVersion) return;
    await updateOnion();
    if (renderVersion !== activeRenderVersion) return;
    hint.classList.toggle("hidden", Boolean(frame.image));
    document.querySelector("#canvas-frame-label").textContent = frame.name.toUpperCase();
    updateHistoryButtons();
  }

  timeViewContent.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".time-frame-edge")) return;
    if (playing) {
      window.cancelAnimationFrame(playbackTimer);
      playbackTimer = null;
      setPlaybackState(false);
    }
    if (event.target.closest("#timeline-playhead")) {
      event.preventDefault();
      timelinePlayhead.setPointerCapture(event.pointerId);
      const move = (moveEvent) => scrubTimeline(moveEvent.clientX);
      const finish = () => {
        timelinePlayhead.removeEventListener("pointermove", move);
        timelinePlayhead.removeEventListener("pointerup", finish);
        timelinePlayhead.removeEventListener("pointercancel", finish);
      };
      scrubTimeline(event.clientX);
      timelinePlayhead.addEventListener("pointermove", move);
      timelinePlayhead.addEventListener("pointerup", finish);
      timelinePlayhead.addEventListener("pointercancel", finish);
      return;
    }
    if (event.button === 0) scrubTimeline(event.clientX);
  });
  timelinePlayhead.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? frames.length - 1 :
      Math.max(0, Math.min(frames.length - 1, activeFrame + (event.key === "ArrowRight" ? 1 : -1)));
    playheadOffset = null;
    activeFrame = next;
    selectedFrames = new Set([next]);
    renderActiveFrame();
  });
  document.querySelectorAll(".timeline-view-button").forEach((button) => {
    button.addEventListener("click", () => setTimelineView(button.dataset.view));
  });

  function renderTimeline() {
    track.replaceChildren();
    frames.forEach((frame, index) => {
      const card = document.createElement("div");
      card.className = `frame-card${index === activeFrame ? " selected" : ""}${selectedFrames.has(index) ? " multi-selected" : ""}`;
      if (frame.tag) card.style.setProperty("--frame-tag", frame.tag);
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", `${frame.name}${index === activeFrame ? ", selected" : ""}`);
      card.setAttribute("aria-pressed", String(selectedFrames.has(index)));
      card.draggable = true;
      const thumbnail = document.createElement("canvas");
      thumbnail.width = 192;
      thumbnail.height = 108;
      thumbnail.className = "frame-thumbnail";
      if (frame.image) {
        const image = new Image();
        image.onload = () => thumbnail.getContext("2d").drawImage(image, 0, 0, 192, 108);
        image.src = frame.image;
      }
      const meta = document.createElement("span");
      meta.className = "frame-meta";
      const name = document.createElement("span");
      name.className = "frame-name";
      name.textContent = `${String(index + 1).padStart(2, "0")} · ${frame.name}`;
      name.title = frame.group ? `${frame.name} · ${frame.group}` : frame.name;
      const duration = document.createElement("span");
      duration.className = "frame-duration";
      duration.textContent = `${Math.round(frame.duration)} ms · ${(frame.duration / 1000).toFixed(2)} s`;
      meta.append(name, duration);
      const actions = document.createElement("span");
      actions.className = "frame-card-actions";
      actions.innerHTML = '<button type="button" class="frame-card-action" data-action="duplicate" title="Duplicate frame" aria-label="Duplicate frame"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button><button type="button" class="frame-card-action delete-action" data-action="delete" title="Delete frame" aria-label="Delete frame"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 11v6m4-6v6M7 7l1 13h8l1-13M9 7V4h6v3"/></svg></button>';
      card.append(thumbnail, actions, meta);
      card.addEventListener("click", (event) => {
        if (event.target.closest(".frame-card-action")) return;
        selectFrame(index, event.shiftKey || event.metaKey || event.ctrlKey);
      });
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectFrame(index, event.shiftKey); }
      });
      actions.addEventListener("click", (event) => {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (action === "duplicate") duplicateFrame(index);
        if (action === "delete") deleteFrame(index);
      });
      card.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        contextFrame = index;
        const menu = document.querySelector("#frame-context-menu");
        menu.hidden = false;
        menu.style.left = `${Math.min(event.clientX, window.innerWidth - 190)}px`;
        menu.style.top = `${Math.min(event.clientY, window.innerHeight - 170)}px`;
      });
      card.addEventListener("dragstart", (event) => {
        dragIndex = index;
        card.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        dragIndex = null;
        card.classList.remove("dragging");
        track.querySelectorAll(".drag-over").forEach((item) => item.classList.remove("drag-over"));
      });
      card.addEventListener("dragover", (event) => {
        event.preventDefault();
        if (dragIndex !== null && dragIndex !== index) card.classList.add("drag-over");
      });
      card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
      card.addEventListener("drop", (event) => {
        event.preventDefault();
        if (dragIndex === null || dragIndex === index) return;
        const [moved] = frames.splice(dragIndex, 1);
        frames.splice(index, 0, moved);
        if (activeFrame === dragIndex) activeFrame = index;
        else if (dragIndex < activeFrame && index >= activeFrame) activeFrame -= 1;
        else if (dragIndex > activeFrame && index <= activeFrame) activeFrame += 1;
        selectedFrames = new Set([activeFrame]);
        renderActiveFrame();
      });
      track.append(card);
    });
    document.querySelector("#frame-count").textContent = `${frames.length} ${frames.length === 1 ? "frame" : "frames"}`;
    renderTimeTrack();
    setTimelineView(timelineView);
    const layerCount = document.querySelector("#layer-list").children.length;
    document.querySelector(".layers-heading small").textContent = `${layerCount} ${layerCount === 1 ? "layer" : "layers"}`;
    scheduleAutosave();
  }

  function selectFrame(index, additive = false) {
    if (playing || index === activeFrame) return;
    if (additive) {
      if (selectedFrames.has(index)) selectedFrames.delete(index);
      else selectedFrames.add(index);
    } else selectedFrames = new Set([index]);
    activeFrame = index;
    renderActiveFrame();
  }

  function makeFrameCopy(source) {
    return { image: source.image, history: [source.image], historyIndex: 0, name: `${source.name} copy`, duration: source.duration, group: source.group || "", tag: source.tag || "" };
  }

  function duplicateFrame(index = activeFrame) {
    frames.splice(index + 1, 0, makeFrameCopy(frames[index]));
    activeFrame = index + 1;
    selectedFrames = new Set([activeFrame]);
    renderActiveFrame();
    showToast("Frame duplicated");
  }

  function deleteFrame(index = activeFrame) {
    if (frames.length === 1) {
      frames[0] = { image: null, history: [], historyIndex: -1, name: "Frame 01", duration: Number(preferences.frameDuration) || 1000 / Number(fpsInput.value || 12), group: "" };
      saveHistory(frames[0]);
      activeFrame = 0;
    } else {
      frames.splice(index, 1);
      activeFrame = Math.min(activeFrame > index ? activeFrame - 1 : activeFrame, frames.length - 1);
    }
    selectedFrames = new Set([activeFrame]);
    renderActiveFrame();
  }

  function getCanvasPoint(event) {
    const rect = drawingCanvas.getBoundingClientRect();
    const point = {
      x: (event.clientX - rect.left) * WIDTH / rect.width,
      y: (event.clientY - rect.top) * HEIGHT / rect.height
    };
    if (preferences.snapToGrid) {
      point.x = Math.round(point.x / 24) * 24;
      point.y = Math.round(point.y / 24) * 24;
    }
    point.x = Math.max(0, Math.min(WIDTH - 1, point.x));
    point.y = Math.max(0, Math.min(HEIGHT - 1, point.y));
    return point;
  }

  drawingCanvas.addEventListener("pointerdown", (event) => {
    if (playing || event.button !== 0) return;
    if (drawLock && drawing) {
      finishStroke();
      return;
    }
    if (tool === "hand") {
      panStart = { x: event.clientX - pan.x, y: event.clientY - pan.y };
      drawingCanvas.setPointerCapture(event.pointerId);
      return;
    }
    if (document.querySelector(".layer-row.active .layer-lock.locked")) {
      showToast("Unlock the selected layer before drawing");
      return;
    }
    if (tool === "eyedropper") {
      const point = getCanvasPoint(event);
      const rgba = drawingContext.getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data;
      if (rgba[3]) setColor(`#${[...rgba].slice(0, 3).map((value) => value.toString(16).padStart(2, "0")).join("")}`);
      return;
    }
    if (tool === "fill") {
      floodFill(getCanvasPoint(event));
      return;
    }
    drawing = true;
    if (!drawLock) drawingCanvas.setPointerCapture(event.pointerId);
    lastPoint = getCanvasPoint(event);
    pointerPressure = preferences.pressure && event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
    strokeStart = lastPoint;
    strokeSnapshot = drawingContext.getImageData(0, 0, WIDTH, HEIGHT);
    drawingContext.beginPath();
    drawingContext.moveTo(lastPoint.x, lastPoint.y);
    drawingContext.lineTo(lastPoint.x, lastPoint.y);
    if (!["line", "rectangle", "circle", "triangle"].includes(tool)) paintSegment(lastPoint, lastPoint);
  });

  drawingCanvas.addEventListener("pointermove", (event) => {
    lastPointerPosition = { x: event.clientX, y: event.clientY };
    updateBrushCursor(event);
    if (panStart) {
      pan = { x: event.clientX - panStart.x, y: event.clientY - panStart.y };
      applyCanvasTransform();
      return;
    }
    if (!drawing) return;
    pointerPressure = preferences.pressure && event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
    let point = getCanvasPoint(event);
    if (stabilizer || brushSmoothing > 0) {
      const factor = stabilizer ? Math.max(0.12, 1 - brushSmoothing * 0.8) : 1 - brushSmoothing * 0.45;
      point = { x: lastPoint.x + (point.x - lastPoint.x) * factor, y: lastPoint.y + (point.y - lastPoint.y) * factor };
    }
    if (["line", "rectangle", "circle", "triangle"].includes(tool)) {
      drawShape(point);
      lastPoint = point;
      return;
    }
    paintSegment(lastPoint, point);
    lastPoint = point;
  });
  window.addEventListener("pointermove", (event) => {
    if (!drawLock || !drawing || event.target === drawingCanvas) return;
    pointerPressure = preferences.pressure && event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
    let point = getCanvasPoint(event);
    if (stabilizer || brushSmoothing > 0) {
      const factor = stabilizer ? Math.max(0.12, 1 - brushSmoothing * 0.8) : 1 - brushSmoothing * 0.45;
      point = { x: lastPoint.x + (point.x - lastPoint.x) * factor, y: lastPoint.y + (point.y - lastPoint.y) * factor };
    }
    if (["line", "rectangle", "circle", "triangle"].includes(tool)) drawShape(point);
    else paintSegment(lastPoint, point);
    lastPoint = point;
  });

  function paintSegment(from, to) {
    drawingContext.save();
    drawingContext.globalAlpha = brushOpacity * colorOpacity * brushFlow * (tool === "highlighter" ? 0.35 : (tool === "marker" ? 0.72 : 1));
    drawingContext.globalCompositeOperation = tool === "eraser" ? "destination-out" : (tool === "highlighter" ? "multiply" : "source-over");
    drawingContext.lineCap = tool === "pixel" ? "square" : "round";
    drawingContext.lineJoin = "round";
    const pressureScale = preferences.pressure ? Math.max(0.15, pointerPressure * 1.7) : 1;
    drawingContext.lineWidth = (tool === "calligraphy" ? Math.max(1, brushSize * Math.abs(Math.sin(Math.atan2(to.y - from.y, to.x - from.x)))) : (tool === "marker" ? brushSize * 1.8 : brushSize)) * pressureScale;
    drawingContext.strokeStyle = brushColor;
    drawingContext.fillStyle = brushColor;
    if (tool === "airbrush") drawingContext.shadowColor = brushColor, drawingContext.shadowBlur = brushSize * (1 - brushHardness) * 2 + 4;
    drawingContext.beginPath();
    drawingContext.moveTo(from.x, from.y);
    drawingContext.lineTo(to.x, to.y);
    drawingContext.stroke();
    drawingContext.restore();
  }

  function drawShape(end) {
    drawingContext.putImageData(strokeSnapshot, 0, 0);
    drawingContext.save();
    drawingContext.globalAlpha = brushOpacity * colorOpacity;
    drawingContext.strokeStyle = brushColor;
    drawingContext.lineWidth = brushSize;
    drawingContext.beginPath();
    if (tool === "line") {
      drawingContext.moveTo(strokeStart.x, strokeStart.y);
      drawingContext.lineTo(end.x, end.y);
    } else if (tool === "rectangle") {
      drawingContext.rect(strokeStart.x, strokeStart.y, end.x - strokeStart.x, end.y - strokeStart.y);
    } else if (tool === "circle") {
      const dx = end.x - strokeStart.x, dy = end.y - strokeStart.y;
      drawingContext.ellipse(strokeStart.x + dx / 2, strokeStart.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
    } else {
      drawingContext.moveTo(strokeStart.x, end.y);
      drawingContext.lineTo(strokeStart.x + (end.x - strokeStart.x) / 2, strokeStart.y);
      drawingContext.lineTo(end.x, end.y);
      drawingContext.closePath();
    }
    drawingContext.stroke();
    drawingContext.restore();
  }

  function floodFill(point) {
    const x = Math.floor(point.x), y = Math.floor(point.y);
    const image = drawingContext.getImageData(0, 0, WIDTH, HEIGHT);
    const data = image.data;
    const start = (y * WIDTH + x) * 4;
    const target = [...data.slice(start, start + 4)];
    const fill = [parseInt(brushColor.slice(1, 3), 16), parseInt(brushColor.slice(3, 5), 16), parseInt(brushColor.slice(5, 7), 16), Math.round(255 * brushOpacity * colorOpacity)];
    if (target.every((value, index) => value === fill[index])) return;
    const stack = [];
    const pushIfMatch = (px, py) => {
      if (px < 0 || py < 0 || px >= WIDTH || py >= HEIGHT) return;
      const offset = (py * WIDTH + px) * 4;
      if (data[offset] !== target[0] || data[offset + 1] !== target[1] || data[offset + 2] !== target[2] || data[offset + 3] !== target[3]) return;
      data.set(fill, offset);
      stack.push([px, py]);
    };
    pushIfMatch(x, y);
    while (stack.length) {
      const [px, py] = stack.pop();
      pushIfMatch(px + 1, py);
      pushIfMatch(px - 1, py);
      pushIfMatch(px, py + 1);
      pushIfMatch(px, py - 1);
    }
    drawingContext.putImageData(image, 0, 0);
    frames[activeFrame].image = drawingCanvas.toDataURL("image/png");
    saveHistory(frames[activeFrame]);
    hint.classList.add("hidden");
    renderTimeline();
    updateHistoryButtons();
  }

  function finishStroke() {
    if (panStart) { panStart = null; return; }
    if (!drawing) return;
    drawing = false;
    drawingContext.globalCompositeOperation = "source-over";
    lastPoint = null;
    frames[activeFrame].image = drawingCanvas.toDataURL("image/png");
    saveHistory(frames[activeFrame]);
    hint.classList.add("hidden");
    renderTimeline();
    updateHistoryButtons();
  }
  drawingCanvas.addEventListener("pointerup", () => { if (!drawLock) finishStroke(); });
  drawingCanvas.addEventListener("pointercancel", finishStroke);
  drawingCanvas.addEventListener("lostpointercapture", finishStroke);

  function updateHistoryButtons() {
    const frame = frames[activeFrame];
    document.querySelector("#undo-button").disabled = frame.historyIndex <= 0;
    document.querySelector("#redo-button").disabled = frame.historyIndex >= frame.history.length - 1;
  }

  async function travelHistory(direction) {
    const renderVersion = ++activeRenderVersion;
    const frame = frames[activeFrame];
    const nextIndex = frame.historyIndex + direction;
    if (nextIndex < 0 || nextIndex >= frame.history.length) return;
    frame.historyIndex = nextIndex;
    frame.image = frame.history[nextIndex];
    await drawSnapshot(drawingContext, frame.image, renderVersion);
    if (renderVersion !== activeRenderVersion) return;
    hint.classList.toggle("hidden", Boolean(frame.image));
    updateHistoryButtons();
    renderTimeline();
    updateOnion();
  }

  async function updateOnion() {
    const renderVersion = ++onionRenderVersion;
    onionContext.clearRect(0, 0, WIDTH, HEIGHT);
    if (!onionSkin || frames.length < 2) return;
    const previousCount = Number(document.querySelector("#onion-previous").value);
    const nextCount = Number(document.querySelector("#onion-next").value);
    const alpha = Number(document.querySelector("#onion-opacity").value) / 100;
    const previousTint = document.querySelector("#onion-tint").value;
    const nextTint = document.querySelector("#onion-next-tint").value;
    const drawTinted = async (frameIndex, distance, tint) => {
      const source = frames[frameIndex]?.image;
      if (!source) return;
      const image = await loadImage(source);
      if (renderVersion !== onionRenderVersion) return;
      const layer = document.createElement("canvas");
      layer.width = WIDTH;
      layer.height = HEIGHT;
      const context = layer.getContext("2d");
      context.drawImage(image, 0, 0, WIDTH, HEIGHT);
      context.globalCompositeOperation = "source-in";
      context.fillStyle = tint;
      context.fillRect(0, 0, WIDTH, HEIGHT);
      onionContext.globalAlpha = alpha / distance;
      onionContext.drawImage(layer, 0, 0);
      onionContext.globalAlpha = 1;
    };
    try {
      for (let distance = previousCount; distance >= 1; distance -= 1) {
        const index = activeFrame - distance;
        if (index >= 0) await drawTinted(index, distance, previousTint);
      }
      for (let distance = nextCount; distance >= 1; distance -= 1) {
        const index = activeFrame + distance;
        if (index < frames.length) await drawTinted(index, distance, nextTint);
      }
    } catch (error) {
      showError(error);
    }
  }

  function setTool(nextTool) {
    tool = nextTool;
    document.querySelectorAll(".tool-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.tool === tool);
    });
    drawingCanvas.style.cursor = tool === "eraser" ? "cell" : (tool === "hand" ? "grab" : "crosshair");
    if (preferences.restoreTool) {
      preferences.lastTool = tool;
      persistPreferences();
    }
  }

  document.querySelectorAll(".tool-button").forEach((button) => button.addEventListener("click", () => setTool(button.dataset.tool)));
  if (preferences.restoreTool && preferences.lastTool) setTool(preferences.lastTool);
  function setDrawLock(enabled) {
    drawLock = Boolean(enabled);
    preferences.drawLock = drawLock;
    document.querySelector("#draw-lock-button").classList.toggle("active", drawLock);
    document.querySelector("#draw-lock-button").setAttribute("aria-pressed", String(drawLock));
    document.querySelector("#draw-lock-button").setAttribute("aria-label", `Draw Lock Mode ${drawLock ? "on" : "off"}`);
    document.querySelector("#setting-draw-lock").checked = drawLock;
    const hint = document.querySelector(".tool-hint");
    const icon = document.createElement("span");
    icon.className = "hint-icon";
    icon.textContent = drawLock ? "✎" : "i";
    hint.replaceChildren(icon, document.createTextNode(drawLock
      ? " Draw Lock active · Click to start, move to draw, click to finish · "
      : " Draw on the canvas. Use "));
    const shortcut = document.createElement("kbd");
    shortcut.textContent = drawLock ? String(preferences.drawShortcut || "d").toUpperCase() : "⌘ Z";
    hint.append(shortcut, ...(drawLock ? [] : [document.createTextNode(" to undo.")]));
    persistPreferences();
  }
  document.querySelector("#draw-lock-button").addEventListener("click", () => setDrawLock(!drawLock));
  if (drawLock) setDrawLock(true);
  function updateBrushCursor(event) {
    const cursor = document.querySelector("#brush-cursor");
    if (!cursorVisible || tool === "hand" || tool === "eyedropper" || playing) {
      cursor.style.display = "none";
      return;
    }
    const point = getCanvasPoint(event);
    const localScale = drawingCanvas.clientWidth / WIDTH;
    const size = brushSize * (tool === "marker" ? 1.8 : 1) * localScale;
    cursor.style.display = "block";
    cursor.style.width = `${Math.max(1, size)}px`;
    cursor.style.height = `${Math.max(1, size)}px`;
    cursor.style.left = `${point.x * localScale}px`;
    cursor.style.top = `${point.y * localScale}px`;
    cursor.style.borderColor = brushColor;
  }
  function refreshBrushCursor() {
    if (lastPointerPosition) updateBrushCursor({ clientX: lastPointerPosition.x, clientY: lastPointerPosition.y });
  }
  function updateBrushPreview() {
    const preview = document.querySelector("#brush-preview-mark");
    preview.style.width = `${Math.max(4, Math.min(70, brushSize * 2))}px`;
    preview.style.height = `${Math.max(2, Math.min(22, brushSize * 0.8))}px`;
    preview.style.backgroundColor = brushColor;
    preview.style.opacity = String(brushOpacity);
    preview.style.boxShadow = `0 0 ${Math.round(brushSize / 2)}px ${brushColor}88`;
    refreshBrushCursor();
  }
  function hslToHex(h, s, l) {
    const hue = (n) => {
      const k = (n + h / 30) % 12;
      const a = s * Math.min(l, 1 - l);
      return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return `#${[hue(0), hue(8), hue(4)].map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`;
  }
  function renderColorSuggestions() {
    const rgb = [1, 3, 5].map((offset) => parseInt(brushColor.slice(offset, offset + 2), 16) / 255);
    const max = Math.max(...rgb), min = Math.min(...rgb);
    const delta = max - min;
    let hue = 0;
    if (delta) {
      if (max === rgb[0]) hue = 60 * (((rgb[1] - rgb[2]) / delta) % 6);
      else if (max === rgb[1]) hue = 60 * ((rgb[2] - rgb[0]) / delta + 2);
      else hue = 60 * ((rgb[0] - rgb[1]) / delta + 4);
    }
    hue = (hue + 360) % 360;
    const lightness = (max + min) / 2;
    const saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
    const suggestions = [
      [hue - 30, "Analogous"], [hue + 30, "Analogous"],
      [hue + 120, "Triadic"], [hue + 180, "Complementary"], [hue + 240, "Triadic"]
    ];
    const container = document.querySelector("#harmony-swatches");
    container.replaceChildren();
    suggestions.forEach(([suggestedHue, harmony]) => {
      const color = hslToHex((suggestedHue + 360) % 360, saturation, lightness);
      const swatch = document.createElement("button");
      swatch.className = "swatch";
      swatch.style.setProperty("--swatch", color);
      swatch.title = `${harmony}: ${color.toUpperCase()}`;
      swatch.setAttribute("aria-label", `${harmony} color ${color}`);
      swatch.addEventListener("click", () => setColor(color));
      container.append(swatch);
    });
  }
  function renderFavoriteColors() {
    const container = document.querySelector("#favorite-colors");
    container.replaceChildren();
    favoriteColors.forEach((color) => {
      const swatch = document.createElement("button");
      swatch.className = "swatch";
      swatch.style.setProperty("--swatch", color);
      swatch.title = `Favorite ${color.toUpperCase()}`;
      swatch.setAttribute("aria-label", `Use favorite color ${color}`);
      swatch.addEventListener("click", () => setColor(color));
      container.append(swatch);
    });
  }
  document.querySelector("#favorite-brush").addEventListener("click", (event) => {
    savedBrushPreset = {
      size: brushSizeInput.value,
      opacity: document.querySelector("#brush-opacity").value,
      flow: document.querySelector("#brush-flow").value,
      hardness: document.querySelector("#brush-hardness").value,
      smoothing: document.querySelector("#brush-smoothing").value
    };
    const preset = document.querySelector("#brush-preset");
    let favorite = preset.querySelector('[value="favorite"]');
    if (!favorite) {
      favorite = new Option("★ Favorite brush", "favorite");
      preset.add(favorite);
    }
    preset.value = "favorite";
    event.currentTarget.textContent = "★";
    showToast("Brush preset saved");
  });
  document.querySelector("#brush-preset").addEventListener("change", (event) => {
    const presets = {
      sketch: { size: 5, opacity: 72, flow: 68, hardness: 35, smoothing: 40 },
      ink: { size: 3, opacity: 100, flow: 100, hardness: 92, smoothing: 28 },
      marker: { size: 12, opacity: 86, flow: 100, hardness: 72, smoothing: 16 },
      air: { size: 22, opacity: 42, flow: 38, hardness: 12, smoothing: 24 }
    };
    const preset = event.target.value === "favorite" ? savedBrushPreset : presets[event.target.value];
    if (!preset) return;
    for (const [key, value] of Object.entries(preset)) {
      const input = document.querySelector(`#brush-${key}`);
      input.value = String(value);
      input.dispatchEvent(new Event("input"));
    }
    updateBrushPreview();
  });
  brushSizeInput.addEventListener("input", () => {
    brushSize = Number(brushSizeInput.value);
    document.querySelector("#brush-size-value").textContent = `${brushSize} px`;
    const progress = ((brushSize - 1) / 39) * 100;
    brushSizeInput.style.background = `linear-gradient(to right,var(--accent) 0%,var(--accent) ${progress}%,#3b3947 ${progress}%,#3b3947 100%)`;
    updateBrushPreview();
  });
  brushColorInput.addEventListener("input", () => {
    brushColor = brushColorInput.value;
    syncColorFields();
    if (recentColors[0] !== brushColor) recentColors.unshift(brushColor);
    recentColors.splice(8);
    renderRecentColors();
    renderColorSuggestions();
    updateBrushPreview();
    document.querySelector("#brush-preview-mark").style.backgroundColor = brushColor;
  });
  document.querySelectorAll(".swatch").forEach((swatch) => swatch.addEventListener("click", () => {
    brushColorInput.value = swatch.dataset.color;
    brushColorInput.dispatchEvent(new Event("input"));
  }));
  document.querySelector("#onion-toggle").addEventListener("click", (event) => {
    onionSkin = event.currentTarget.getAttribute("aria-pressed") !== "true";
    event.currentTarget.setAttribute("aria-pressed", String(onionSkin));
    preferences.onionEnabled = onionSkin;
    persistPreferences();
    updateOnion();
  });
  document.querySelector("#undo-button").addEventListener("click", () => travelHistory(-1));
  document.querySelector("#redo-button").addEventListener("click", () => travelHistory(1));

  document.querySelector("#clear-frame").addEventListener("click", () => {
    drawingContext.clearRect(0, 0, WIDTH, HEIGHT);
    frames[activeFrame].image = null;
    saveHistory(frames[activeFrame]);
    hint.classList.remove("hidden");
    renderTimeline();
    updateHistoryButtons();
  });

  const settingInputs = [
    ["#brush-opacity", "#brush-opacity-value", (value) => { brushOpacity = value / 100; }],
    ["#brush-flow", "#brush-flow-value", (value) => { brushFlow = value / 100; }],
    ["#brush-hardness", "#brush-hardness-value", (value) => { brushHardness = value / 100; }],
    ["#brush-smoothing", "#brush-smoothing-value", (value) => { brushSmoothing = value / 100; }],
    ["#onion-previous", "#onion-previous-value", updateOnion],
    ["#onion-next", "#onion-next-value", updateOnion],
    ["#onion-opacity", "#onion-opacity-value", updateOnion]
  ];
  settingInputs.forEach(([inputSelector, valueSelector, callback]) => {
    const input = document.querySelector(inputSelector);
    input.addEventListener("input", () => {
      const value = Number(input.value);
      document.querySelector(valueSelector).textContent = `${value}${inputSelector.includes("onion-previous") || inputSelector.includes("onion-next") ? "" : "%"}`;
      callback(value);
      if (inputSelector === "#brush-smoothing") {
        preferences.smoothing = value;
        document.querySelector("#setting-smoothing").value = String(value);
        persistPreferences();
      } else if (inputSelector === "#onion-opacity") {
        preferences.onionOpacity = value;
        document.querySelector("#setting-onion-opacity").value = String(value);
        persistPreferences();
      } else if (inputSelector === "#onion-previous") {
        preferences.onionPrevious = value;
        document.querySelector("#setting-onion-previous").value = String(value);
        persistPreferences();
      } else if (inputSelector === "#onion-next") {
        preferences.onionFuture = value;
        document.querySelector("#setting-onion-future").value = String(value);
        persistPreferences();
      }
    });
  });
  document.querySelector("#brush-stabilizer").addEventListener("change", (event) => { stabilizer = event.target.checked; });
  document.querySelector("#color-opacity").addEventListener("input", (event) => {
    colorOpacity = Number(event.target.value) / 100;
    document.querySelector("#color-opacity-value").textContent = `${event.target.value}%`;
  });
  document.querySelector("#onion-tint").addEventListener("input", (event) => {
    preferences.onionTint = event.currentTarget.value;
    persistPreferences();
    updateOnion();
  });
  document.querySelector("#onion-next-tint").addEventListener("input", (event) => {
    preferences.onionNextTint = event.currentTarget.value;
    persistPreferences();
    updateOnion();
  });
  document.querySelector("#color-r").addEventListener("change", syncRgbColor);
  document.querySelector("#color-g").addEventListener("change", syncRgbColor);
  document.querySelector("#color-b").addEventListener("change", syncRgbColor);
  ["h", "s", "l"].forEach((key) => document.querySelector(`#color-${key}`).addEventListener("change", syncHslColor));
  document.querySelector("#color-gradient").addEventListener("input", (event) => {
    document.querySelector("#color-h").value = event.target.value;
    syncHslColor();
  });
  const presets = {
    Neon: ["#f72585", "#b5179e", "#7209b7", "#4361ee", "#4cc9f0", "#f9c74f"],
    Pastel: ["#ffadad", "#ffd6a5", "#fdffb6", "#caffbf", "#9bf6ff", "#bdb2ff"],
    Anime: ["#ff5c8a", "#ffc857", "#3da5d9", "#72d6c9", "#b388eb", "#f7f7ff"],
    "Pixel Art": ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070"],
    "Dark Mode": ["#0f172a", "#334155", "#64748b", "#94a3b8", "#cbd5e1", "#a78bfa"],
    Nature: ["#264653", "#2a9d8f", "#8ab17d", "#e9c46a", "#f4a261", "#e76f51"],
    Sunset: ["#560bad", "#b5179e", "#f72585", "#ff6b6b", "#fca311", "#ffd166"],
    Cyberpunk: ["#ff00a8", "#00f5d4", "#9b5de5", "#00bbf9", "#fee440", "#f15bb5"],
    Custom: []
  };
  let customPalette = [];
  function renderPalette(colors) {
    const swatches = document.querySelector(".color-swatches");
    swatches.replaceChildren();
    colors.forEach((color) => {
      const swatch = document.createElement("button");
      swatch.className = "swatch";
      swatch.style.setProperty("--swatch", color);
      swatch.dataset.color = color;
      swatch.title = color.toUpperCase();
      swatch.setAttribute("aria-label", `Use ${color}`);
      swatch.addEventListener("click", () => setColor(color));
      swatches.append(swatch);
    });
  }
  document.querySelector("#palette-select").addEventListener("change", (event) => {
    renderPalette(event.target.value === "Custom" ? customPalette : presets[event.target.value]);
  });
  renderPalette(presets.Neon);
  document.querySelector("#palette-save").addEventListener("click", () => {
    if (!customPalette.includes(brushColor)) customPalette.push(brushColor);
    document.querySelector("#palette-select").value = "Custom";
    renderPalette(customPalette);
    favoriteColors.add(brushColor);
    renderFavoriteColors();
    showToast("Color saved to palette and favorites");
  });
  function setColor(color) {
    brushColorInput.value = color;
    brushColorInput.dispatchEvent(new Event("input"));
  }
  document.querySelector("#color-value").addEventListener("change", (event) => {
    const value = event.target.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) setColor(value);
    else event.target.value = brushColor.toUpperCase();
  });
  function renderRecentColors() {
    const container = document.querySelector("#recent-colors");
    container.replaceChildren();
    recentColors.forEach((color) => {
      const swatch = document.createElement("button");
      swatch.className = "swatch";
      swatch.style.setProperty("--swatch", color);
      swatch.title = `Recent ${color}`;
      swatch.setAttribute("aria-label", `Use recent color ${color}`);
      swatch.addEventListener("click", () => setColor(color));
      container.append(swatch);
    });
  }
  function syncColorFields() {
    brushColor = brushColorInput.value;
    document.querySelector("#color-value").value = brushColor.toUpperCase();
    const [r, g, b] = [1, 3, 5].map((offset) => parseInt(brushColor.slice(offset, offset + 2), 16));
    ["r", "g", "b"].forEach((key, index) => { document.querySelector(`#color-${key}`).value = [r, g, b][index]; });
    const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
    const delta = max - min;
    let h = 0;
    if (delta) {
      if (max === r / 255) h = ((g - b) / 255 / delta) % 6;
      else if (max === g / 255) h = (b - r) / 255 / delta + 2;
      else h = (r - g) / 255 / delta + 4;
    }
    h = (h * 60 + 360) % 360;
    const l = (max + min) / 2;
    const s = delta ? delta / (1 - Math.abs(2 * l - 1)) : 0;
    document.querySelector("#color-h").value = Math.round(h);
    document.querySelector("#color-s").value = Math.round(s * 100);
    document.querySelector("#color-l").value = Math.round(l * 100);
    document.querySelector("#color-gradient").value = Math.round(h);
  }
  function syncRgbColor() {
    const values = ["r", "g", "b"].map((key) => Math.max(0, Math.min(255, Number(document.querySelector(`#color-${key}`).value) || 0)));
    setColor(`#${values.map((value) => value.toString(16).padStart(2, "0")).join("")}`);
  }
  function syncHslColor() {
    const h = (Number(document.querySelector("#color-h").value) || 0) / 360;
    const s = Math.max(0, Math.min(100, Number(document.querySelector("#color-s").value) || 0)) / 100;
    const l = Math.max(0, Math.min(100, Number(document.querySelector("#color-l").value) || 0)) / 100;
    const hue = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const values = s ? [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)] : [l, l, l];
    setColor(`#${values.map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`);
  }
  syncColorFields();
  renderColorSuggestions();
  updateBrushPreview();

  document.querySelector("#frame-context-menu").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    const frame = frames[contextFrame];
    if (!frame || !action) return;
    if (action === "duplicate") duplicateFrame(contextFrame);
    if (action === "copy") { clipboardFrame = makeFrameCopy(frame); showToast("Frame copied"); }
    if (action === "paste" && clipboardFrame) {
      frames.splice(contextFrame + 1, 0, makeFrameCopy(clipboardFrame));
      activeFrame = contextFrame + 1;
      selectedFrames = new Set([activeFrame]);
      renderActiveFrame();
    }
    if (action === "delete") deleteFrame(contextFrame);
    if (action === "rename") {
      const name = window.prompt("Rename frame:", frame.name);
      if (name?.trim()) { frame.name = name.trim(); renderTimeline(); }
    }
    if (action === "duration") {
      const duration = Number(window.prompt("Frame duration in milliseconds:", String(Math.round(frame.duration))));
      if (Number.isFinite(duration) && duration >= 20 && duration <= 10000) {
        frame.duration = duration;
        renderTimeline();
      } else if (duration) showToast("Duration must be between 20 and 10000 ms");
    }
    if (action === "group") {
      const group = window.prompt("Frame group name:", frame.group || "Scene 1");
      if (group?.trim()) {
        const indices = selectedFrames.has(contextFrame) ? selectedFrames : new Set([contextFrame]);
        indices.forEach((index) => { frames[index].group = group.trim(); });
        showToast(`Grouped ${indices.size} frame${indices.size === 1 ? "" : "s"}`);
        renderTimeline();
      }
    }
    const frameTags = { "tag-violet": "#bd8cff", "tag-blue": "#72a8ff", "tag-green": "#64d5ac", "tag-orange": "#ffb36b", "tag-clear": "" };
    if (Object.hasOwn(frameTags, action)) {
      frame.tag = frameTags[action];
      renderTimeline();
    }
    document.querySelector("#frame-context-menu").hidden = true;
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#frame-context-menu")) document.querySelector("#frame-context-menu").hidden = true;
  });
  document.querySelector("#shortcuts-button").addEventListener("click", () => document.querySelector("#shortcuts-dialog").showModal());
  document.querySelector("#close-shortcuts").addEventListener("click", () => document.querySelector("#shortcuts-dialog").close());
  const zoomSelect = document.querySelector("#zoom-select");
  function setZoom(nextZoom, fit = false) {
    zoomToFit = fit;
    zoom = Math.max(0.2, Math.min(3, nextZoom));
    if (fit) pan = { x: 0, y: 0 };
    applyCanvasTransform();
  }
  function fitCanvasToScreen() {
    const stage = document.querySelector("#canvas-stage");
    const availableWidth = Math.max(180, stage.clientWidth - 64);
    const availableHeight = Math.max(120, stage.clientHeight - 70);
    setZoom(Math.min(availableWidth / WIDTH, availableHeight / HEIGHT, 1.5), true);
  }
  document.querySelector("#fit-canvas").addEventListener("click", fitCanvasToScreen);
  zoomSelect.addEventListener("change", () => {
    if (zoomSelect.value === "fit") fitCanvasToScreen();
    else setZoom(Number(zoomSelect.value));
  });
  document.querySelector("#zoom-in").addEventListener("click", () => setZoom(zoom * 1.15));
  document.querySelector("#zoom-out").addEventListener("click", () => setZoom(zoom / 1.15));
  document.querySelector("#canvas-stage").addEventListener("wheel", (event) => {
    event.preventDefault();
    setZoom(zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08));
  }, { passive: false });
  function applyCanvasTransform() {
    document.querySelector("#canvas-wrap").style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    if (zoomToFit) {
      zoomSelect.value = "fit";
    } else {
      let option = [...zoomSelect.options].find((item) => item.value !== "fit" && Math.abs(Number(item.value) - zoom) < 0.005);
      if (!option) {
        option = new Option(`${Math.round(zoom * 100)}%`, zoom.toFixed(2));
        zoomSelect.add(option);
      }
      zoomSelect.value = option.value;
    }
    refreshBrushCursor();
  }
  requestAnimationFrame(fitCanvasToScreen);
  window.addEventListener("resize", () => { if (zoomToFit) fitCanvasToScreen(); });
  document.querySelectorAll(".panel-resizer").forEach((handle) => {
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      const side = handle.dataset.resize;
      const workspace = document.querySelector(".workspace");
      const panel = document.querySelector(side === "tools" ? ".tool-panel" : ".layers-panel");
      const startX = event.clientX;
      const startWidth = panel.getBoundingClientRect().width;
      handle.classList.add("dragging");
      handle.setPointerCapture(event.pointerId);
      const resize = (moveEvent) => {
        const delta = moveEvent.clientX - startX;
        const width = side === "tools" ? startWidth + delta : startWidth - delta;
        workspace.style.setProperty(side === "tools" ? "--tools-width" : "--layers-width", `${Math.max(140, Math.min(window.innerWidth * 0.32, width))}px`);
      };
      const finish = () => {
        handle.classList.remove("dragging");
        handle.removeEventListener("pointermove", resize);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", finish);
        if (zoomToFit) fitCanvasToScreen();
      };
      handle.addEventListener("pointermove", resize);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("pointercancel", finish);
    });
    handle.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const side = handle.dataset.resize;
      const workspace = document.querySelector(".workspace");
      const property = side === "tools" ? "--tools-width" : "--layers-width";
      const panel = document.querySelector(side === "tools" ? ".tool-panel" : ".layers-panel");
      const delta = event.key === "ArrowRight" ? 12 : -12;
      const width = panel.getBoundingClientRect().width + (side === "tools" ? delta : -delta);
      workspace.style.setProperty(property, `${Math.max(140, Math.min(window.innerWidth * 0.32, width))}px`);
      if (zoomToFit) fitCanvasToScreen();
    });
  });
  drawingCanvas.addEventListener("pointerleave", () => {
    lastPointerPosition = null;
    document.querySelector("#brush-cursor").style.display = "none";
  });
  document.querySelector("#add-frame").addEventListener("click", () => {
    frames.splice(activeFrame + 1, 0, { image: null, history: [], historyIndex: -1, name: `Frame ${String(frames.length + 1).padStart(2, "0")}`, duration: Number(preferences.frameDuration) || 1000 / Number(fpsInput.value || 12), group: "" });
    activeFrame += 1;
    selectedFrames = new Set([activeFrame]);
    saveHistory(frames[activeFrame]);
    renderActiveFrame();
  });

  let clipboardFrame = null;
  document.querySelector("#layer-list").innerHTML = '<div class="layer-row active" data-layer="Sketch" draggable="true"><button class="layer-visibility" title="Toggle layer visibility" aria-label="Toggle layer visibility"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg></button><span class="layer-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/></svg></span><span class="layer-name">Sketch</span><button class="layer-lock" title="Lock layer" aria-label="Lock layer"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></button></div>';
  document.querySelector(".layers-heading small").textContent = "1 layer";
  document.querySelector("#layer-list").addEventListener("click", (event) => {
    const row = event.target.closest(".layer-row");
    if (row) {
      document.querySelectorAll(".layer-row").forEach((item) => item.classList.toggle("active", item === row));
    }
  });
  document.querySelector("#add-layer").addEventListener("click", () => {
    const count = document.querySelectorAll(".layer-row").length + 1;
    const row = document.createElement("div");
    row.className = "layer-row";
    row.draggable = true;
    row.innerHTML = `<button class="layer-visibility" title="Toggle layer visibility" aria-label="Toggle layer visibility"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg></button><span class="layer-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/></svg></span><span class="layer-name">Layer ${count}</span><button class="layer-lock" title="Lock layer" aria-label="Lock layer"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></button>`;
    document.querySelectorAll(".layer-row").forEach((item) => item.classList.remove("active"));
    row.classList.add("active");
    document.querySelector("#layer-list").append(row);
    document.querySelector(".layers-heading small").textContent = `${count} ${count === 1 ? "layer" : "layers"}`;
  });
  document.querySelector("#layer-list").addEventListener("click", (event) => {
    if (event.target.matches(".layer-visibility")) event.target.classList.toggle("muted");
    if (event.target.matches(".layer-lock")) event.target.classList.toggle("locked");
  });
  document.querySelector("#layer-list").addEventListener("dblclick", (event) => {
    const row = event.target.closest(".layer-row");
    const label = row?.querySelector(".layer-name");
    if (!label) return;
    const name = window.prompt("Rename layer:", label.textContent);
    if (name?.trim()) label.textContent = name.trim();
  });
  let draggedLayer = null;
  document.querySelector("#layer-list").addEventListener("dragstart", (event) => {
    draggedLayer = event.target.closest(".layer-row");
    if (!draggedLayer) return;
    draggedLayer.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
  });
  document.querySelector("#layer-list").addEventListener("dragend", () => {
    draggedLayer?.classList.remove("dragging");
    document.querySelectorAll(".layer-row").forEach((row) => row.classList.remove("drag-over"));
    draggedLayer = null;
  });
  document.querySelector("#layer-list").addEventListener("dragover", (event) => {
    const target = event.target.closest(".layer-row");
    if (!draggedLayer || !target || target === draggedLayer) return;
    event.preventDefault();
    target.classList.add("drag-over");
  });
  document.querySelector("#layer-list").addEventListener("drop", (event) => {
    const target = event.target.closest(".layer-row");
    if (!draggedLayer || !target || target === draggedLayer) return;
    event.preventDefault();
    const bounds = target.getBoundingClientRect();
    event.clientY < bounds.top + bounds.height / 2 ? target.before(draggedLayer) : target.after(draggedLayer);
  });
  document.querySelector("#delete-layer").addEventListener("click", () => {
    const active = document.querySelector(".layer-row.active");
    if (document.querySelectorAll(".layer-row").length <= 1) return showToast("Keep at least one layer");
    active?.remove();
    document.querySelector(".layer-row")?.classList.add("active");
    const count = document.querySelectorAll(".layer-row").length;
    document.querySelector(".layers-heading small").textContent = `${count} ${count === 1 ? "layer" : "layers"}`;
  });
  document.querySelector("#layer-up").addEventListener("click", () => moveLayer(-1));
  document.querySelector("#layer-down").addEventListener("click", () => moveLayer(1));
  function moveLayer(direction) {
    const active = document.querySelector(".layer-row.active");
    if (!active) return;
    const sibling = direction < 0 ? active.previousElementSibling : active.nextElementSibling;
    if (sibling) direction < 0 ? sibling.before(active) : sibling.after(active);
  }

  function setPlaybackState(isPlaying) {
    playing = isPlaying;
    document.querySelector("#play-button").disabled = playing;
    document.querySelector("#pause-button").disabled = !playing;
    drawingCanvas.style.cursor = playing ? "default" : (tool === "eraser" ? "cell" : (tool === "hand" ? "grab" : "crosshair"));
    if (playing) document.querySelector("#brush-cursor").style.display = "none";
    else refreshBrushCursor();
  }

  function renderPlaybackFrame(index, image, renderVersion) {
    if (!playing || renderVersion !== activeRenderVersion) return;
    const frame = frames[index];
    selectedFrames = new Set([index]);
    drawingContext.clearRect(0, 0, WIDTH, HEIGHT);
    if (image) drawingContext.drawImage(image, 0, 0, WIDTH, HEIGHT);
    hint.classList.toggle("hidden", Boolean(frame.image));
    document.querySelector("#canvas-frame-label").textContent = frame.name.toUpperCase();
    document.querySelector("#undo-button").disabled = frame.historyIndex <= 0;
    document.querySelector("#redo-button").disabled = frame.historyIndex >= frame.history.length - 1;
    track.querySelectorAll(".frame-card").forEach((card, cardIndex) => {
      card.classList.toggle("selected", cardIndex === index);
      card.classList.toggle("multi-selected", cardIndex === index);
      card.setAttribute("aria-pressed", String(cardIndex === index));
    });
    timeTrack.querySelectorAll(".time-frame").forEach((segment, segmentIndex) => {
      segment.classList.toggle("selected", segmentIndex === index);
    });
    updatePlayheadPosition();
  }

  function play() {
    if (playing || frames.length < 2) return;
    playheadOffset = null;
    updatePlayheadPosition();
    if (!loopPlayback && activeFrame === frames.length - 1) {
      activeFrame = 0;
    }
    setPlaybackState(true);
    onionContext.clearRect(0, 0, WIDTH, HEIGHT);
    const renderVersion = ++activeRenderVersion;
    const imageCache = new Map();
    const getFrameImage = (index) => {
      const source = frames[index]?.image;
      if (!source) return Promise.resolve(null);
      let imagePromise = imageCache.get(source);
      if (!imagePromise) {
        imagePromise = loadImage(source);
        imagePromise.catch(() => {});
        imageCache.set(source, imagePromise);
        if (imageCache.size > 4) imageCache.delete(imageCache.keys().next().value);
      }
      return imagePromise;
    };
    const preloadNextFrame = (index) => {
      const nextIndex = index === frames.length - 1 ? (loopPlayback ? 0 : -1) : index + 1;
      if (nextIndex >= 0) getFrameImage(nextIndex).catch(() => {});
    };
    const frameDuration = (index) => frames[index].duration || 1000 / Number(fpsInput.value);
    let index = activeFrame;
    let nextFrameAt;
    const stopPlaybackOnError = (error) => {
      console.error("Could not render an animation frame during playback.", error);
      showError(error);
      pause();
    };
    const advance = async (timestamp) => {
      if (!playing || renderVersion !== activeRenderVersion) return;
      if (timestamp >= nextFrameAt) {
        let nextIndex = index;
        while (timestamp >= nextFrameAt) {
          if (nextIndex === frames.length - 1) {
            if (!loopPlayback) {
              activeFrame = frames.length - 1;
              playbackTimer = null;
              setPlaybackState(false);
              renderActiveFrame();
              return;
            }
            nextIndex = 0;
          } else {
            nextIndex += 1;
          }
          nextFrameAt += frameDuration(nextIndex);
        }
        index = nextIndex;
        activeFrame = index;
        try {
          const image = await getFrameImage(index);
          if (!playing || renderVersion !== activeRenderVersion) return;
          renderPlaybackFrame(index, image, renderVersion);
          preloadNextFrame(index);
        } catch (error) {
          stopPlaybackOnError(error);
          return;
        }
      }
      playbackTimer = window.requestAnimationFrame(advance);
    };
    getFrameImage(index).then((image) => {
      if (!playing || renderVersion !== activeRenderVersion) return;
      renderPlaybackFrame(index, image, renderVersion);
      preloadNextFrame(index);
      nextFrameAt = performance.now() + frameDuration(index);
      playbackTimer = window.requestAnimationFrame(advance);
    }).catch(stopPlaybackOnError);
  }
  function pause() {
    if (!playing) return;
    window.cancelAnimationFrame(playbackTimer);
    playbackTimer = null;
    setPlaybackState(false);
    renderActiveFrame();
  }
  document.querySelector("#play-button").addEventListener("click", play);
  document.querySelector("#pause-button").addEventListener("click", pause);
  function setLoopPlayback(enabled) {
    loopPlayback = Boolean(enabled);
    preferences.loop = loopPlayback;
    preferences.playbackMode = loopPlayback ? "loop" : "once";
    applyPreferencesToControls();
    persistPreferences();
  }
  document.querySelector("#loop-button").addEventListener("click", () => setLoopPlayback(!loopPlayback));
  document.querySelector("#setting-loop").addEventListener("change", (event) => setLoopPlayback(event.currentTarget.checked));
  document.querySelector("#setting-playback").addEventListener("change", (event) => setLoopPlayback(event.currentTarget.value === "loop"));
  document.querySelector("#setting-autosave").addEventListener("change", (event) => {
    preferences.autoSave = event.currentTarget.checked;
    if (!preferences.autoSave) window.clearTimeout(autosaveTimer);
    persistPreferences();
    if (preferences.autoSave) scheduleAutosave();
    else document.querySelector("#save-status-label").textContent = "Auto-save off";
  });
  document.querySelector("#setting-theme").addEventListener("change", (event) => {
    preferences.theme = event.currentTarget.value;
    applyPreferenceAppearance();
    persistPreferences();
  });
  document.querySelector("#setting-grid").addEventListener("change", (event) => {
    preferences.showGrid = event.currentTarget.checked;
    applyPreferenceAppearance();
    persistPreferences();
  });
  document.querySelector("#setting-snap").addEventListener("change", (event) => {
    preferences.snapToGrid = event.currentTarget.checked;
    persistPreferences();
  });
  document.querySelector("#setting-canvas-size").addEventListener("change", async (event) => {
    const [width, height] = event.currentTarget.value.split("x").map(Number);
    try {
      await resizeCanvas(width, height);
      preferences.canvasSize = event.currentTarget.value;
      persistPreferences();
      scheduleAutosave();
    } catch (error) {
      showError(error);
      event.currentTarget.value = `${WIDTH}x${HEIGHT}`;
    }
  });
  async function resizeCanvas(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      throw new Error("Choose a valid canvas size.");
    }
    if (width === WIDTH && height === HEIGHT) return;
    const images = await Promise.all(frames.map((frame) => frame.image ? loadImage(frame.image) : null));
    WIDTH = width;
    HEIGHT = height;
    for (const canvas of [drawingCanvas, onionCanvas]) {
      canvas.width = width;
      canvas.height = height;
    }
    drawingContext.lineCap = "round";
    drawingContext.lineJoin = "round";
    drawingContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
    onionContext.lineCap = "round";
    onionContext.lineJoin = "round";
    onionContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
    frames.forEach((frame, index) => {
      if (images[index]) {
        const scaled = document.createElement("canvas");
        scaled.width = width;
        scaled.height = height;
        scaled.getContext("2d").drawImage(images[index], 0, 0, width, height);
        frame.image = scaled.toDataURL("image/png");
      }
      frame.history = [frame.image];
      frame.historyIndex = 0;
    });
    document.querySelector("#canvas-wrap").style.width = `${width}px`;
    document.querySelector("#canvas-wrap").style.height = `${height}px`;
    document.querySelector(".canvas-caption > span:last-child").textContent = `${width} × ${height} px · ${width / height === 16 / 9 ? "16:9" : "Custom"}`;
    applyCanvasTransform();
    await renderActiveFrame();
  }
  fpsInput.addEventListener("change", () => {
    fpsInput.value = String(Math.max(1, Math.min(24, Number(fpsInput.value) || 12)));
    preferences.fps = Number(fpsInput.value);
    document.querySelector("#setting-fps").value = fpsInput.value;
    persistPreferences();
    renderTimeline();
    if (playing) {
      pause();
      play();
    }
  });
  document.querySelector("#setting-fps").addEventListener("change", (event) => {
    fpsInput.value = event.currentTarget.value;
    fpsInput.dispatchEvent(new Event("change"));
  });
  document.querySelector("#setting-duration").addEventListener("change", (event) => {
    const duration = Math.max(20, Math.min(10000, Number(event.currentTarget.value) || 83));
    event.currentTarget.value = String(duration);
    preferences.frameDuration = duration;
    persistPreferences();
  });
  document.querySelector("#setting-draw-lock").addEventListener("change", (event) => setDrawLock(event.currentTarget.checked));
  document.querySelector("#setting-smoothing").addEventListener("input", (event) => {
    const smoothing = document.querySelector("#brush-smoothing");
    smoothing.value = event.currentTarget.value;
    smoothing.dispatchEvent(new Event("input"));
  });
  document.querySelector("#setting-cursor-preview").addEventListener("change", (event) => {
    cursorVisible = event.currentTarget.checked;
    preferences.cursorPreview = cursorVisible;
    refreshBrushCursor();
    persistPreferences();
  });
  document.querySelector("#setting-pressure").addEventListener("change", (event) => {
    preferences.pressure = event.currentTarget.checked;
    persistPreferences();
  });
  document.querySelector("#setting-last-tool").addEventListener("change", (event) => {
    preferences.restoreTool = event.currentTarget.checked;
    if (preferences.restoreTool) preferences.lastTool = tool;
    persistPreferences();
  });
  document.querySelector("#setting-onion-opacity").addEventListener("input", (event) => {
    const input = document.querySelector("#onion-opacity");
    input.value = event.currentTarget.value;
    input.dispatchEvent(new Event("input"));
  });
  document.querySelector("#setting-onion-previous").addEventListener("change", (event) => {
    const input = document.querySelector("#onion-previous");
    input.value = event.currentTarget.value;
    input.dispatchEvent(new Event("input"));
  });
  document.querySelector("#setting-onion-future").addEventListener("change", (event) => {
    const input = document.querySelector("#onion-next");
    input.value = event.currentTarget.value;
    input.dispatchEvent(new Event("input"));
  });
  for (const [settingSelector, inputSelector] of [
    ["#setting-onion-tint", "#onion-tint"],
    ["#setting-onion-next-tint", "#onion-next-tint"]
  ]) {
    document.querySelector(settingSelector).addEventListener("input", (event) => {
      const input = document.querySelector(inputSelector);
      input.value = event.currentTarget.value;
      input.dispatchEvent(new Event("input"));
    });
  }
  for (const [selector, key] of [
    ["#setting-low-performance", "lowPerformance"],
    ["#setting-large-buttons", "largeButtons"],
    ["#setting-colorblind", "colorblind"]
  ]) {
    document.querySelector(selector).addEventListener("change", (event) => {
      preferences[key] = event.currentTarget.checked;
      applyPreferenceAppearance();
      persistPreferences();
    });
  }
  document.querySelector("#setting-render-quality").addEventListener("change", (event) => {
    preferences.renderQuality = event.currentTarget.value;
    drawingContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
    onionContext.imageSmoothingEnabled = preferences.renderQuality !== "fast";
    persistPreferences();
  });
  document.querySelector("#setting-hardware-acceleration").addEventListener("change", (event) => {
    preferences.hardwareAcceleration = event.currentTarget.checked;
    applyPreferenceAppearance();
    persistPreferences();
  });
  document.querySelector("#setting-ui-scale").addEventListener("change", (event) => {
    preferences.uiScale = Number(event.currentTarget.value);
    applyPreferenceAppearance();
    persistPreferences();
  });
  document.querySelector("#setting-language").addEventListener("change", (event) => {
    preferences.language = event.currentTarget.value;
    persistPreferences();
  });
  document.querySelector("#setting-draw-shortcut").addEventListener("keydown", (event) => {
    if (event.key.trim().length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    preferences.drawShortcut = event.key.toLowerCase();
    event.currentTarget.value = event.key.toUpperCase();
    document.querySelector("#draw-lock-button").title = `Draw Lock Mode (${event.currentTarget.value})`;
    document.querySelector("#draw-lock-button span").textContent = event.currentTarget.value;
    document.querySelector("#draw-lock-shortcut-label").textContent = event.currentTarget.value;
    persistPreferences();
  });
  document.querySelector("#settings-button").addEventListener("click", () => document.querySelector("#settings-dialog").showModal());
  document.querySelector("#close-settings").addEventListener("click", () => document.querySelector("#settings-dialog").close());

  document.querySelector("#rename-project").addEventListener("click", () => {
    const name = window.prompt("Name your animation:", document.querySelector("#project-name").textContent);
    if (name && name.trim()) {
      document.querySelector("#project-name").textContent = name.trim();
      scheduleAutosave();
    }
  });
  document.querySelector("#export-project").addEventListener("click", () => {
    const project = {
      format: "animatix-studio",
      version: 1,
      name: document.querySelector("#project-name").textContent,
      width: WIDTH,
      height: HEIGHT,
      fps: Number(fpsInput.value),
      frames: frames.map((frame) => frame.image),
      frameData: frames.map(({ name, duration, group, tag }) => ({ name, duration, group, tag }))
    };
    const blob = new Blob([JSON.stringify(project)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${project.name.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "animatix-project"}.animatix`;
    anchor.click();
    URL.revokeObjectURL(url);
    showToast("Project exported");
  });
  document.querySelector("#import-project").addEventListener("click", () => document.querySelector("#project-file").click());
  document.querySelector("#project-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const project = JSON.parse(await file.text());
      if (!isValidProject(project)) {
        throw new Error("This is not a valid Animatix Studio project.");
      }
      await validateProjectImages(project);
      const importedWidth = project.width == null ? WIDTH : Number(project.width);
      const importedHeight = project.height == null ? HEIGHT : Number(project.height);
      if (!Number.isInteger(importedWidth) || !Number.isInteger(importedHeight) ||
          importedWidth < 1 || importedHeight < 1 || importedWidth > 4096 || importedHeight > 4096) {
        throw new Error("Project canvas dimensions must be between 1 and 4096 pixels.");
      }
      pause();
      await resizeCanvas(importedWidth, importedHeight);
      frames.splice(0, frames.length, ...project.frames.map((image, index) => {
        const metadata = project.frameData?.[index] || {};
        const frame = { image, name: typeof metadata.name === "string" ? metadata.name : `Frame ${String(index + 1).padStart(2, "0")}`, duration: Number(metadata.duration) || 1000 / (Number(project.fps) || 12), group: typeof metadata.group === "string" ? metadata.group : "", tag: typeof metadata.tag === "string" ? metadata.tag : "", history: [], historyIndex: -1 };
        frame.history.push(image);
        frame.historyIndex = 0;
        return frame;
      }));
      activeFrame = 0;
      selectedFrames = new Set([0]);
      document.querySelector("#project-name").textContent = typeof project.name === "string" ? project.name : "Untitled animation";
      fpsInput.value = String(Math.max(1, Math.min(24, Number(project.fps) || 12)));
      await renderActiveFrame();
      showToast("Project opened");
    } catch (error) {
      showError(error);
    } finally {
      event.target.value = "";
    }
  });

  function showToast(message) {
    const toast = document.querySelector("#toast");
    toast.textContent = message;
    toast.classList.add("visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 2200);
  }
  function showError(error) {
    showToast(error instanceof Error ? error.message : "Something went wrong.");
  }

  function openCommandPalette() {
    const dialog = document.querySelector("#command-dialog");
    if (!dialog.open) dialog.showModal();
    const search = document.querySelector("#command-search");
    search.value = "";
    document.querySelectorAll("#command-list button").forEach((item) => { item.hidden = false; });
    search.focus();
  }
  document.querySelector("#command-button").addEventListener("click", openCommandPalette);
  document.querySelector("#command-button-timeline").addEventListener("click", openCommandPalette);
  document.querySelector("#command-search").addEventListener("input", (event) => {
    const query = event.target.value.trim().toLowerCase();
    document.querySelectorAll("#command-list button").forEach((item) => {
      item.hidden = !item.textContent.toLowerCase().includes(query);
    });
  });
  document.querySelector("#command-list").addEventListener("click", (event) => {
    const command = event.target.closest("[data-command]")?.dataset.command;
    if (!command) return;
    document.querySelector("#command-dialog").close();
    const commands = {
      brush: () => setTool("brush"),
      pencil: () => setTool("pencil"),
      hand: () => setTool("hand"),
      "add-frame": () => document.querySelector("#add-frame").click(),
      play: () => playing ? pause() : play(),
      "draw-lock": () => setDrawLock(!drawLock),
      settings: () => document.querySelector("#settings-dialog").showModal(),
      fit: fitCanvasToScreen,
      export: () => document.querySelector("#export-project").click(),
      shortcuts: () => document.querySelector("#shortcuts-dialog").showModal()
    };
    commands[command]?.();
  });
  document.querySelector("#help-button").addEventListener("click", () => document.querySelector("#welcome-dialog").showModal());
  document.querySelector("#close-welcome").addEventListener("click", () => document.querySelector("#welcome-dialog").close());
  document.querySelector("#notifications-button").addEventListener("click", () => showToast("You're all caught up."));
  document.querySelector("#project-name").addEventListener("input", scheduleAutosave);
  document.querySelector("#project-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    }
  });
  document.querySelector("#project-name").addEventListener("blur", (event) => {
    event.currentTarget.textContent = event.currentTarget.textContent.trim() || "Untitled animation";
    scheduleAutosave();
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openCommandPalette();
      return;
    }
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) travelHistory(1);
      else travelHistory(-1);
      return;
    }
    if (typing || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      if (event.key.toLowerCase() === "d") {
        event.preventDefault();
        duplicateFrame();
      } else if (event.key.toLowerCase() === "c") {
        clipboardFrame = makeFrameCopy(frames[activeFrame]);
        showToast("Frame copied");
      } else if (event.key.toLowerCase() === "v" && clipboardFrame) {
        frames.splice(activeFrame + 1, 0, makeFrameCopy(clipboardFrame));
        activeFrame += 1;
        selectedFrames = new Set([activeFrame]);
        renderActiveFrame();
      }
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      if (playing) pause();
      else play();
    } else if (event.key.toLowerCase() === String(preferences.drawShortcut || "d").toLowerCase()) {
      setDrawLock(!drawLock);
    } else if (event.key.toLowerCase() === "b") setTool("brush");
    else if (event.key.toLowerCase() === "p") setTool("pencil");
    else if (event.key.toLowerCase() === "e") setTool("eraser");
    else if (event.key.toLowerCase() === "i") setTool("eyedropper");
    else if (event.key.toLowerCase() === "h") setTool("hand");
    else if (event.key.toLowerCase() === "f") document.querySelector("#add-frame").click();
    else if (event.key === "0") fitCanvasToScreen();
    else if (event.key === "+" || event.key === "=") setZoom(zoom * 1.15);
    else if (event.key === "-") setZoom(zoom / 1.15);
    else if (event.key === "?") document.querySelector("#shortcuts-dialog").showModal();
  });
  if (autosaveLoadError) showToast("Could not connect to Supabase. Check the connection and table setup.");
})();
