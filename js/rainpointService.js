/**
 * KH COCOSCALE — FARM WEATHER STATION (LIGHT, TEMP, HUMIDITY & RAIN) BRIDGE
 * Pulls real-time telemetry from Firebase RTDB (/weather_devices/weather-01.json)
 * and historical logs from the Farm Weather Station Google Sheet Apps Script endpoint.
 */

class RainpointService {
  static WEATHER_RTDB_URL = "https://kh-agrifarm-default-rtdb.asia-southeast1.firebasedatabase.app/weather_devices/weather-01.json";
  static WEATHER_SHEET_EXEC_URL = "https://script.google.com/macros/s/AKfycbzjwD6LuNSgaC4mDKymHxUg6Ieb14AVkFbJnIxixVzbIAhshHhNFBUpVMl_5tyZ5Sgo/exec";

  static PROBE_OPTIONS = [
    { id: "p1_s1", label: "KH Farm Weather Station (Live + Sheet)" },
    { id: "avg",   label: "KH Farm Weather Station (All Plots)" },
    { id: "none",  label: "None (Disable Weather Overlay)" }
  ];

  static async fetchTelemetry(endpointUrl, cacheKey = "kh_cocoscale_rainpoint_v1") {
    const customRtdb = (endpointUrl && endpointUrl.includes("weather_devices"))
      ? endpointUrl.trim()
      : RainpointService.WEATHER_RTDB_URL;

    const rtdbSep = customRtdb.includes("?") ? "&" : "?";
    const rtdbUrl = `${customRtdb}${rtdbSep}_cb=${Date.now()}`;
    const sheetUrl = `${RainpointService.WEATHER_SHEET_EXEC_URL}?_cb=${Date.now()}`;

    try {
      const [rtdbRes, sheetRes] = await Promise.allSettled([
        fetch(rtdbUrl, { cache: "no-store", credentials: "omit" }),
        fetch(sheetUrl, { cache: "no-store", credentials: "omit" })
      ]);

      let liveWeather = null;
      if (rtdbRes.status === "fulfilled" && rtdbRes.value.ok) {
        const j = await rtdbRes.value.json();
        if (j && (j.temp_c !== undefined || j.lux !== undefined || j.updated_at !== undefined)) {
          liveWeather = j;
        }
      }

      let historyItems = [];
      if (sheetRes.status === "fulfilled" && sheetRes.value.ok) {
        const sj = await sheetRes.value.json();
        if (sj && sj.ok && Array.isArray(sj.items)) {
          historyItems = sj.items;
        }
      }

      if (!liveWeather && historyItems.length === 0) {
        throw new Error("Unable to reach Farm Weather Station RTDB or Sheet");
      }

      const payload = {
        source: "weather_station",
        liveWeather,
        historyItems
      };

      try {
        localStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), payload }));
      } catch (_) {}

      return { ok: true, message: "Farm Weather synced", payload };
    } catch (err) {
      try {
        const raw = localStorage.getItem(cacheKey);
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached && cached.payload) {
            return { ok: false, cached: true, message: err.message || "Offline cache", payload: cached.payload };
          }
        }
      } catch (_) {}

      return { ok: false, message: err.message || "Unable to reach Farm Weather Station.", payload: null };
    }
  }

  /**
   * Extract live weather snapshot + chronological [{ ts, ms, temp, lux, humidity, rainPct }] series
   */
  static extractProbeSeries(payload, probeKey = "p1_s1") {
    if (!payload || !probeKey || probeKey === "none") {
      return { enabled: false, live: null, series: [] };
    }

    if (payload.source === "weather_station" || payload.liveWeather || Array.isArray(payload.historyItems)) {
      const w = payload.liveWeather || null;
      const items = Array.isArray(payload.historyItems) ? payload.historyItems : [];
      const series = [];

      for (const it of items) {
        const ms = Number(it.ts);
        if (!Number.isFinite(ms) || ms <= 0) continue;
        const temp = (it.temp !== null && it.temp !== undefined && it.temp !== "") ? Number(it.temp) : null;
        const lux = (it.lux !== null && it.lux !== undefined && it.lux !== "") ? Math.round(Number(it.lux)) : null;
        const humidity = (it.hum !== null && it.hum !== undefined && it.hum !== "") ? Number(it.hum) : null;
        const rainPct = (it.rainPct !== null && it.rainPct !== undefined && it.rainPct !== "") ? Number(it.rainPct) : null;
        if (temp === null && lux === null) continue;
        series.push({
          ts: new Date(ms),
          ms,
          temp: Number.isFinite(temp) ? temp : null,
          lux: Number.isFinite(lux) ? lux : null,
          humidity: Number.isFinite(humidity) ? humidity : null,
          rainPct: Number.isFinite(rainPct) ? rainPct : null
        });
      }

      series.sort((a, b) => a.ms - b.ms);

      let live = null;
      if (w) {
        const syncMs = Number(w.updated_at) || Date.now();
        const syncDate = new Date(syncMs);
        const ageMinutes = Math.max(0, Math.round((Date.now() - syncMs) / 60000));
        const tempVal = (w.dht_valid !== false && w.temp_c !== undefined && w.temp_c !== null) ? Number(w.temp_c) : null;
        const humVal = (w.dht_valid !== false && w.humidity !== undefined && w.humidity !== null) ? Number(w.humidity) : null;
        const luxVal = (w.lux !== undefined && w.lux !== null) ? Math.round(Number(w.lux)) : null;
        const rainVal = (w.rain_pct !== undefined && w.rain_pct !== null) ? Number(w.rain_pct) : null;
        const batVal = (w.battery_pct !== undefined && w.battery_pct !== null) ? Math.round(Number(w.battery_pct)) : null;

        live = {
          probeKey,
          probeLabel: "Weather-01",
          temperature: Number.isFinite(tempVal) ? tempVal : null,
          lux: Number.isFinite(luxVal) ? luxVal : null,
          humidity: Number.isFinite(humVal) ? humVal : null,
          rainPct: Number.isFinite(rainVal) ? rainVal : null,
          battery: Number.isFinite(batVal) ? batVal : null,
          syncTimeStr: syncDate.toLocaleTimeString(),
          syncDate,
          ageMinutes
        };

        const lastMs = series.length > 0 ? series[series.length - 1].ms : 0;
        if (syncMs > lastMs + 30000 && (live.temperature !== null || live.lux !== null)) {
          series.push({
            ts: syncDate,
            ms: syncMs,
            temp: live.temperature,
            lux: live.lux,
            humidity: live.humidity,
            rainPct: live.rainPct
          });
        }
      } else if (series.length > 0) {
        const last = series[series.length - 1];
        live = {
          probeKey,
          probeLabel: "Weather-01",
          temperature: last.temp,
          lux: last.lux,
          humidity: last.humidity,
          rainPct: last.rainPct,
          battery: null,
          syncTimeStr: last.ts.toLocaleTimeString(),
          syncDate: last.ts,
          ageMinutes: Math.max(0, Math.round((Date.now() - last.ms) / 60000))
        };
      }

      return {
        enabled: true,
        live,
        series
      };
    }

    const sensorsRoot = payload.soilSensors || {};
    const plots = sensorsRoot.plots || {};
    const p1Sensors = plots["plot-1"]?.sensors || [];
    const p2Sensors = plots["plot-2"]?.sensors || [];

    const d01 = p1Sensors[0] || null;
    const d02 = p2Sensors.find((s) => s.slot === "D02" || s.slot === "s1") || p2Sensors[0] || null;
    const d03 = p2Sensors.find((s) => s.slot === "D03" || s.slot === "s2") || p2Sensors[1] || null;

    let liveObj = null;
    let probeLabel = "";

    if (probeKey === "p1_s1" && d01) {
      probeLabel = "Plot 1 · D01";
      liveObj = d01;
    } else if (probeKey === "p2_s1" && d02) {
      probeLabel = "Plot 2 · D02";
      liveObj = d02;
    } else if (probeKey === "p2_s2" && d03) {
      probeLabel = "Plot 2 · D03";
      liveObj = d03;
    } else if (probeKey === "avg") {
      const available = [d01, d02, d03].filter(Boolean);
      if (available.length > 0) {
        probeLabel = "Farm Avg";
        const avgTemp = available.reduce((s, x) => s + Number(x.temperature || 0), 0) / available.length;
        const avgLux = available.reduce((s, x) => s + Number(x.lux || 0), 0) / available.length;
        const minBat = Math.min(...available.map((x) => Number(x.battery ?? 100)));
        liveObj = {
          temperature: Math.round(avgTemp * 10) / 10,
          lux: Math.round(avgLux),
          battery: minBat,
          syncTime: available[0].syncTime || sensorsRoot.lastUpdated || ""
        };
      }
    }

    let live = null;
    if (liveObj) {
      const syncDate = this.parseRainpointTimestamp(liveObj.syncTime || sensorsRoot.lastUpdated);
      const ageMinutes = syncDate ? Math.max(0, Math.round((Date.now() - syncDate.getTime()) / 60000)) : null;
      live = {
        probeKey,
        probeLabel,
        temperature: Number.isFinite(Number(liveObj.temperature)) ? Number(liveObj.temperature) : null,
        lux: Number.isFinite(Number(liveObj.lux)) ? Math.round(Number(liveObj.lux)) : null,
        battery: liveObj.battery ?? null,
        syncTimeStr: liveObj.syncTime || "",
        syncDate,
        ageMinutes
      };
    }

    // Parse historical records from soilHistory.records
    const rawRecords = payload.soilHistory?.records || [];
    const series = [];

    for (const r of rawRecords) {
      const ts = this.parseRainpointTimestamp(r.timestamp);
      if (!ts) continue;

      let temp = null;
      let lux = null;

      if (probeKey === "p1_s1") {
        temp = r.p1_s1_temp ?? r.temp ?? null;
        lux = r.p1_s1_lux ?? r.lux ?? null;
      } else if (probeKey === "p2_s1") {
        temp = r.p2_s1_temp ?? r.temp ?? null;
        lux = r.p2_s1_lux ?? r.lux ?? null;
      } else if (probeKey === "p2_s2") {
        temp = r.p2_s2_temp ?? r.temp ?? null;
        lux = r.p2_s2_lux ?? r.lux ?? null;
      } else if (probeKey === "avg") {
        const tVals = [r.p1_s1_temp, r.p2_s1_temp, r.p2_s2_temp].filter((v) => v !== undefined && v !== null);
        const lVals = [r.p1_s1_lux, r.p2_s1_lux, r.p2_s2_lux].filter((v) => v !== undefined && v !== null);
        temp = tVals.length ? Math.round((tVals.reduce((a, b) => a + Number(b), 0) / tVals.length) * 10) / 10 : (r.temp ?? null);
        lux = lVals.length ? Math.round(lVals.reduce((a, b) => a + Number(b), 0) / lVals.length) : (r.lux ?? null);
      }

      const numTemp = temp !== null && temp !== "" ? Number(temp) : null;
      const numLux = lux !== null && lux !== "" ? Math.round(Number(lux)) : null;
      if (numTemp === null && numLux === null) continue;

      series.push({
        ts,
        ms: ts.getTime(),
        temp: Number.isFinite(numTemp) ? numTemp : null,
        lux: Number.isFinite(numLux) ? numLux : null
      });
    }

    // Append current live reading if newer than last historical record
    if (live && live.syncDate) {
      const liveMs = live.syncDate.getTime();
      const lastMs = series.length > 0 ? series[series.length - 1].ms : 0;
      if (liveMs > lastMs + 60000) {
        series.push({
          ts: live.syncDate,
          ms: liveMs,
          temp: live.temperature,
          lux: live.lux
        });
      }
    }

    series.sort((a, b) => a.ms - b.ms);

    return {
      enabled: true,
      live,
      series
    };
  }

  static parseRainpointTimestamp(str) {
    if (!str) return null;
    const s = String(str).trim();
    if (!s) return null;

    if (s.includes("T")) {
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? null : d;
    }

    // Format "2026-11-03 12:55" or "2026-11-03 12:54:30" (Malaysia GMT+8)
    const isoLike = s.replace(" ", "T");
    const withTz = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(isoLike)
      ? `${isoLike}:00+08:00`
      : (/([+-]\d{2}:?\d{2}|Z)$/.test(isoLike) ? isoLike : `${isoLike}+08:00`);
    const d = new Date(withTz);
    return Number.isNaN(d.getTime()) ? null : d;
  }
}

window.RainpointService = RainpointService;
