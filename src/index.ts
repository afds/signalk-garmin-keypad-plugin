import {
  PLUGIN_ID, PGN_FAST, DEFAULT_SRC, SEND_GAP_MS, PROP_DISP_CNT, PROP_DISPLAY, PROP_SLEEP,
  PROP_BACKLIGHT, PROP_BRIGHTNESS, PROP_COLOR, BACKLIGHT_LEVELS, BACKLIGHT_DIM, COLORS,
  parseGroupId, parseHexBytes,
} from "./protocol";
import {
  buildSelectPreset,
  buildSavePreset,
  buildPageNav,
  buildSleepWake,
  buildDisplaySelect,
  buildBacklight,
  buildBrightness,
  buildColor,
  isValidBrightness,
  setGroupId,
  setFingerprint,
  getGroupId,
  extractGroupIdFromPayload,
  parsePropertyPayload,
  ensureCounterAbove,
  resetDiscovery,
  PgnMessage,
  PropertyMessage,
} from "./n2k";

const pgnDefinitions = require('./pgns')

interface PluginOptions {
  sourceAddress: number
  groupId?: string
  displayCount?: number
  fingerprint?: string
}

interface PluginState {
  sleeping: boolean;
  displayCount: number;
  activeDisplay: number;
  backlight: number | null;   // 0 = full, 1 = dim (to brightness), 2 = off; null until seen on the bus
  brightness: number | null;  // percent; null until seen on the bus
  color: number | null;       // index into COLORS; null until seen on the bus
}

// Properties whose last value is reported by /state, learned from display broadcasts.
const TRACKED_PROPERTIES = [PROP_BACKLIGHT, PROP_BRIGHTNESS, PROP_COLOR];

// canboat emits field Ids (camelCase) by default; fall back to field Names for
// older parser configurations (useCamelCompat exposes both).
function readFields(f: any) {
  return {
    mfr: f?.manufacturerCode ?? f?.["Manufacturer Code"],
    cmd: f?.command ?? f?.["Command"],
    rawPayload: f?.payload ?? f?.["Payload"],
  };
}

export default function (app: any) {
  const debug = (...args: any[]) => app.debug(...args)

  let options: PluginOptions = { sourceAddress: DEFAULT_SRC }
  let sleeping = false;
  let displayCount = 0
  let activeDisplay = 0
  let n2kDiscoveryListener: ((msg: any) => void) | null = null
  let propertyListener: ((msg: any) => void) | null = null
  let rawInputListener: ((msg: any) => void) | null = null;
  let started = false;
  // One pending retry per property: a newer command cancels the older retry.
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const displayAddresses = new Set<number>();
  const syncedProperties = new Set<string>();
  const propertyValues = new Map<string, number>();
  // Outgoing messages, sent SEND_GAP_MS apart (see SEND_GAP_MS).
  const sendQueue: PgnMessage[] = [];
  let sendTimer: ReturnType<typeof setTimeout> | null = null;

  function src(): number {
    return options.sourceAddress ?? DEFAULT_SRC;
  }

  function effectiveDisplayCount(): number {
    return displayCount > 0 ? displayCount : displayAddresses.size;
  }

  function parsePayload(raw: any): Buffer | null {
    if (!raw) return null;
    if (Buffer.isBuffer(raw)) return raw;
    if (typeof raw === "string" && raw.includes(" ")) {
      return Buffer.from(raw.split(" ").map((b) => parseInt(b, 16)));
    }
    if (typeof raw === "string") {
      return Buffer.from(raw, "hex");
    }
    return null;
  }

  function emit(pgn: PgnMessage): void {
    sendQueue.push(pgn);
    if (!sendTimer) sendNext();
  }

  function sendNext(): void {
    const pgn = sendQueue.shift();
    if (!pgn) {
      sendTimer = null;
      return;
    }
    debug("Sending PGN %d: %j", pgn.pgn, pgn);
    app.emit("nmea2000JsonOut", pgn);
    sendTimer = setTimeout(sendNext, SEND_GAP_MS);
  }

  // Send a property command with lazy discovery retry.
  // On first use of each property, the display will NACK with stored
  // counter/fingerprint. rawInputHandler syncs from the NACK, then
  // the retry (250ms later) sends with corrected values.
  function emitWithRetry(buildFn: () => PgnMessage, property: string): void {
    clearTimeout(retryTimers.get(property));
    retryTimers.delete(property);
    emit(buildFn());
    if (!syncedProperties.has(property)) {
      retryTimers.set(property, setTimeout(() => {
        retryTimers.delete(property);
        debug("Retry %s after discovery sync", property);
        emit(buildFn());
      }, 250));
    }
  }

  // Counter/fingerprint sync from any property message of our group
  // (a display NACK or another keypad's command both carry the stored values).
  function syncFromProperty(prop: PropertyMessage, msgSrc: number, via: string): void {
    const groupId = getGroupId();
    if (!groupId || !prop.groupId.equals(groupId)) return;
    if (prop.seq === null) {
      debug("Ignoring invalid counter bytes (%s): %s src=%d", via, prop.name, msgSrc);
      return;
    }
    ensureCounterAbove(prop.name, prop.seq);
    syncedProperties.add(prop.name);
    debug("Counter sync (%s): %s src=%d seq=%d", via, prop.name, msgSrc, prop.seq);
    const [t3, t4] = prop.fingerprint;
    if (t3 !== 0 || t4 !== 0) setFingerprint([t3, t4], prop.name);
  }

  const plugin = {
    id: PLUGIN_ID,
    name: "Garmin GNX Keypad",
    description: "Garmin GNX Keypad on NMEA 2000 to control GNX instrument displays",

    schema: {
      type: "object" as const,
      title: "Garmin GNX Keypad",
      properties: {
        sourceAddress: {
          type: "number" as const,
          title: "Source Address",
          description: "NMEA 2000 source address for the keypad (note: the CAN gateway may override this)",
          default: 0,
        },
        groupId: {
          type: "string" as const,
          title: "GNX Group ID (optional)",
          description:
            'Manual override for the 4-byte GNX group binding token (8 hex digits, e.g. "80d99efc"). ' +
            "Leave blank to auto-discover from the first heartbeat or property message on the bus. " +
            "Find it in bytes 10-13 of any PGN 126720 0xe5/0xe7 message on your GNX bus.",
          default: "",
        },
        displayCount: {
          type: "number" as const,
          title: "Display Count (optional)",
          description:
            "Number of GNX displays in the group. Set to 0 to auto-discover from bus traffic. " +
            "Set manually if auto-discovery fails (displays only broadcast count during startup).",
          default: 0,
        },
        fingerprint: {
          type: "string" as const,
          title: "Keypad Fingerprint (optional)",
          description:
            'Manual override for the 2-byte keypad fingerprint (4 hex digits, e.g. "f9a9"). ' +
            "Leave blank to auto-discover from the first property response on the bus. " +
            "Displays reject property commands from a fingerprint that doesn't match their stored value.",
          default: "",
        },
      },
    },

    start: function (props: PluginOptions) {
      options = {
        sourceAddress: props.sourceAddress ?? DEFAULT_SRC,
      };
      sleeping = false;
      displayCount = 0;
      activeDisplay = 0;
      displayAddresses.clear();
      syncedProperties.clear();
      propertyValues.clear();
      resetDiscovery();

      app.emitPropertyValue("canboat-custom-pgns", pgnDefinitions);
      debug("Registered custom PGN definitions");

      if (props.displayCount && props.displayCount > 0) {
        displayCount = props.displayCount;
        debug("Display count set from config: %d", displayCount);
      }

      const manualFingerprintHex = props.fingerprint?.trim();
      if (manualFingerprintHex) {
        try {
          const fp = parseHexBytes(manualFingerprintHex, 2, "fingerprint");
          setFingerprint([fp[0], fp[1]]);
          debug("Keypad fingerprint set from config: %s", fp.toString("hex"));
        } catch (err) {
          debug("Invalid fingerprint in config, will auto-discover: %s", err);
        }
      }

      const manualGroupId = props.groupId?.trim();
      let groupIdDiscovered = false;
      if (manualGroupId) {
        try {
          setGroupId(parseGroupId(manualGroupId));
          groupIdDiscovered = true;
          debug("Group ID set from config: %s", manualGroupId);
        } catch (err) {
          debug("Invalid groupId in config, will auto-discover: %s", err);
        }
      }

      // Read raw actisense input BEFORE canboatjs parsing to get full trailing
      // bytes (fingerprint + counter) that canboatjs truncates from the Payload.
      // shortcut: only parses Actisense-style "ts,prio,pgn,src,dst,len,hex..." lines;
      // other gateways (YDWG, iKonvert, SocketCAN) rely on propHandler's decoded Payload.
      const rawInputHandler = (msg: any) => {
        if (typeof msg !== "string") return;
        const parts = msg.split(",");
        if (parts.length < 9) return;
        if (parseInt(parts[2]) !== PGN_FAST) return;
        const msgSrc = parseInt(parts[3]);
        if (!displayAddresses.has(msgSrc)) return;
        if (parts[6] !== "e5" || parts[8] !== "e5") return;
        if (parseInt(parts[5]) < 40) return;
        const dataBytes = parts.slice(6).map((h: string) => parseInt(h, 16));
        const prop = parsePropertyPayload(Buffer.from(dataBytes.slice(3)));
        if (prop) syncFromProperty(prop, msgSrc, "raw");
      };
      app.on("canboatjs:rawoutput", rawInputHandler);
      rawInputListener = rawInputHandler;

      const discoveryHandler = (msg: any) => {
        if (msg.pgn !== PGN_FAST) return;
        const { mfr, cmd, rawPayload } = readFields(msg.fields);
        if (mfr !== 229 && mfr !== "Garmin") return;
        if (cmd !== 0xe5 && cmd !== 0xe7) return;
        const payload = parsePayload(rawPayload);

        if (!groupIdDiscovered && payload) {
          const groupId = extractGroupIdFromPayload(payload, cmd);
          if (groupId) {
            groupIdDiscovered = true;
            setGroupId(groupId);
            const hex = groupId.toString("hex");
            debug("Group ID auto-discovered: %s", hex);
            app.setPluginStatus(`Running — group ${hex}`);
          }
        }

        // Heartbeat payload[13]: 0x01 = display, 0x00 = keypad. Only count displays of our group.
        const ourGroup = getGroupId();
        if (cmd === 0xe7 && payload && payload.length >= 14 && payload[13] === 0x01 &&
            ourGroup && extractGroupIdFromPayload(payload, cmd)?.equals(ourGroup)) {
          if (!displayAddresses.has(msg.src)) {
            displayAddresses.add(msg.src);
            debug("Display discovered at src=%d (total: %d)", msg.src, displayAddresses.size);
          }
        }
      };
      app.on("N2KAnalyzerOut", discoveryHandler);
      n2kDiscoveryListener = discoveryHandler;

      const propHandler = (msg: any) => {
        if (msg.pgn !== PGN_FAST) return;
        const { mfr, cmd, rawPayload } = readFields(msg.fields);
        if (mfr !== 229 && mfr !== "Garmin") return;
        if (cmd !== 0xe5) return;
        const prop = parsePropertyPayload(parsePayload(rawPayload));
        const groupId = getGroupId();
        if (!prop || !groupId || !prop.groupId.equals(groupId)) return;
        syncFromProperty(prop, msg.src, "decoded");
        const propName = prop.name;
        const value = prop.value;

        if (propName === PROP_DISP_CNT && value > 0 && displayCount === 0) {
          displayCount = value;
          debug("Display count discovered: %d", displayCount);
        }
        // While a retry is pending this is the NACK of the first attempt; the retry decides.
        if (propName === PROP_DISPLAY && !retryTimers.has(PROP_DISPLAY)) {
          activeDisplay = value;
          debug("Active display updated: %d", activeDisplay);
        }
        if (TRACKED_PROPERTIES.includes(propName) && !retryTimers.has(propName)) {
          propertyValues.set(propName, value);
          debug("%s updated: %d", propName, value);
        }
      };
      app.on("N2KAnalyzerOut", propHandler);
      propertyListener = propHandler;

      started = true;
      app.setPluginStatus("Started");
      debug("Plugin started, src=%d", src());
    },

    stop: function () {
      started = false;
      retryTimers.forEach((t) => clearTimeout(t));
      retryTimers.clear();
      if (sendTimer) clearTimeout(sendTimer);
      sendTimer = null;
      sendQueue.length = 0;
      if (n2kDiscoveryListener) {
        app.removeListener("N2KAnalyzerOut", n2kDiscoveryListener);
        n2kDiscoveryListener = null;
      }
      if (propertyListener) {
        app.removeListener("N2KAnalyzerOut", propertyListener);
        propertyListener = null;
      }
      if (rawInputListener) {
        app.removeListener("canboatjs:rawoutput", rawInputListener);
        rawInputListener = null;
      }
      displayAddresses.clear();
      syncedProperties.clear();
      debug("Plugin stopped");
    },

    registerWithRouter: function (router: any) {
      router.use((_req: any, _res: any, next: any) => {
        // Routes stay mounted after stop: never put anything on the bus then.
        if (_req.method === "POST" && !started) {
          return _res.status(503).json({ error: "plugin is not running" });
        }
        if (_req.method === "POST") {
          // express.json() may not be available, parse manually if needed
          if (!_req.body && _req.headers["content-type"]?.includes("application/json")) {
            let data = "";
            _req.on("data", (chunk: string) => {
              data += chunk;
            });
            _req.on("end", () => {
              try {
                _req.body = JSON.parse(data);
              } catch {
                _req.body = {};
              }
              next();
            });
            return;
          }
        }
        next();
      });

      const noGroup = (res: any) =>
        res.status(503).json({ error: "GNX group ID not discovered yet: wait for bus traffic or set it in plugin config" });

      router.get("/state", (_req: any, res: any) => {
        const state: PluginState = {
          sleeping,
          displayCount: effectiveDisplayCount(),
          activeDisplay,
          backlight: propertyValues.get(PROP_BACKLIGHT) ?? null,
          brightness: propertyValues.get(PROP_BRIGHTNESS) ?? null,
          color: propertyValues.get(PROP_COLOR) ?? null,
        };
        res.json(state);
      });

      router.post("/preset/select", (req: any, res: any) => {
        const index = req.body?.index;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 3) {
          return res.status(400).json({ error: "index must be an integer 0-3" });
        }
        emit(buildSelectPreset(index, src()));
        res.json({ ok: true });
      });

      router.post("/preset/save", (req: any, res: any) => {
        const index = req.body?.index;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 3) {
          return res.status(400).json({ error: "index must be an integer 0-3" });
        }
        emit(buildSavePreset(index, src()));
        res.json({ ok: true });
      });

      router.post("/page", (req: any, res: any) => {
        const direction = req.body?.direction;
        if (direction !== "next" && direction !== "previous") {
          return res.status(400).json({ error: 'direction must be "next" or "previous"' });
        }
        emit(buildPageNav(direction, src()));
        res.json({ ok: true });
      });

      router.post("/display/select", (req: any, res: any) => {
        const index = req.body?.index;
        if (typeof index !== "number" || !Number.isInteger(index)) {
          return res.status(400).json({ error: "index must be an integer" });
        }
        let target = index;
        const count = effectiveDisplayCount();
        if (count > 0) {
          target = ((index % count) + count) % count;
        } else if (index < 0 || index > 255) {
          return res.status(400).json({ error: "index must be 0-255" });
        }
        if (!getGroupId()) return noGroup(res);
        emitWithRetry(() => buildDisplaySelect(target, src()), PROP_DISPLAY);
        activeDisplay = target;
        res.json({ ok: true, displayIndex: target });
      });

      router.post("/display/cycle", (req: any, res: any) => {
        const direction = req.body?.direction;
        if (direction !== "up" && direction !== "down") {
          return res.status(400).json({ error: 'direction must be "up" or "down"' });
        }
        const count = effectiveDisplayCount();
        if (count === 0) {
          return res.status(409).json({ error: "display count unknown: set Display Count in plugin config" });
        }
        if (!getGroupId()) return noGroup(res);
        const delta = direction === "down" ? 1 : -1;
        const next = (((activeDisplay + delta) % count) + count) % count;
        emitWithRetry(() => buildDisplaySelect(next, src()), PROP_DISPLAY);
        activeDisplay = next;
        res.json({ ok: true, displayIndex: next });
      });

      const setBacklight = (level: number, res: any) => {
        emitWithRetry(() => buildBacklight(level, src()), PROP_BACKLIGHT);
        propertyValues.set(PROP_BACKLIGHT, level);
        res.json({ ok: true, level });
      };

      router.post("/backlight", (req: any, res: any) => {
        const level = req.body?.level;
        if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level >= BACKLIGHT_LEVELS) {
          return res.status(400).json({ error: `level must be an integer 0-${BACKLIGHT_LEVELS - 1} (0 = full, 1 = dim, 2 = off)` });
        }
        if (!getGroupId()) return noGroup(res);
        setBacklight(level, res);
      });

      // Same as the keypad's backlight button: full -> dim -> off -> full.
      router.post("/backlight/cycle", (_req: any, res: any) => {
        if (!getGroupId()) return noGroup(res);
        const current = propertyValues.get(PROP_BACKLIGHT) ?? 0;
        setBacklight((current + 1) % BACKLIGHT_LEVELS, res);
      });

      router.post("/brightness", (req: any, res: any) => {
        const percent = req.body?.percent;
        if (!isValidBrightness(percent)) {
          return res.status(400).json({ error: "percent must be 10-100 in steps of 10" });
        }
        if (!getGroupId()) return noGroup(res);
        emitWithRetry(() => buildBrightness(percent, src()), PROP_BRIGHTNESS);
        propertyValues.set(PROP_BRIGHTNESS, percent);
        // Like the keypad: a brightness change also selects the dim level, so the
        // backlight button then cycles dim -> off -> full -> dim at this brightness.
        if (propertyValues.get(PROP_BACKLIGHT) !== BACKLIGHT_DIM) {
          emitWithRetry(() => buildBacklight(BACKLIGHT_DIM, src()), PROP_BACKLIGHT);
          propertyValues.set(PROP_BACKLIGHT, BACKLIGHT_DIM);
        }
        res.json({ ok: true, percent });
      });

      router.post("/color", (req: any, res: any) => {
        const color = req.body?.color;
        if (typeof color !== "number" || !Number.isInteger(color) || color < 0 || color >= COLORS.length) {
          return res.status(400).json({ error: `color must be an integer 0-${COLORS.length - 1} (${COLORS.join(", ")})` });
        }
        if (!getGroupId()) return noGroup(res);
        emitWithRetry(() => buildColor(color, src()), PROP_COLOR);
        propertyValues.set(PROP_COLOR, color);
        res.json({ ok: true, color });
      });

      router.post("/power", (req: any, res: any) => {
        const action = req.body?.action;
        if (action !== "sleep" && action !== "wake") {
          return res.status(400).json({ error: 'action must be "sleep" or "wake"' });
        }
        if (!getGroupId()) return noGroup(res);
        const goToSleep = action === "sleep";
        emitWithRetry(() => buildSleepWake(goToSleep, src()), PROP_SLEEP);
        sleeping = goToSleep;
        res.json({ ok: true });
      });
    },
  };

  return plugin
}
