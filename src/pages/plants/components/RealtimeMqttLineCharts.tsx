import { useEffect, useMemo, useRef, useState } from "react";
import mqtt, { MqttClient } from "mqtt";
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from "recharts";

type MqttPayload =
    | number
    | string
    | {
        value?: number | string;
        ts?: string | number;
        time?: string | number;
        timestamp?: string | number;
        [key: string]: unknown;
    };

type ChartPoint = {
    timeLabel: string;
    value: number;
    ts: number;
};

type ChartMode = "realtime" | "1h" | "6h" | "12h"| "24h";

interface HistoryApiResponse {
    data?: Array<{
        timeLabel?: string;
        value?: number | string;
        ts?: string | number;
    }>;
}

interface RealtimeMqttLineChartProps {
    brokerUrl: string;
    topic: string;
    username?: string;
    password?: string;
    clientId?: string;
    title?: string;
    maxPoints?: number;
    windowMinutes?: number;
    height?: number;
    yDomain?: [number | "auto", number | "auto"];
    lineName?: string;
    historyBaseUrl?: string; // contoh: http://172.20.10.5:1880
}

function formatTimeLabel(date: Date) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    const ss = String(date.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
}

function parsePayload(raw: string): { value: number | null; ts: number } {
    const now = Date.now();

    try {
        const parsed = JSON.parse(raw) as MqttPayload;

        if (typeof parsed === "number") {
            return { value: parsed, ts: now };
        }

        if (typeof parsed === "string") {
            const n = Number(parsed);
            return { value: Number.isFinite(n) ? n : null, ts: now };
        }

        const rawValue = parsed.value;
        const numericValue =
            typeof rawValue === "number"
                ? rawValue
                : typeof rawValue === "string"
                    ? Number(rawValue)
                    : NaN;

        const rawTs = parsed.ts ?? parsed.time ?? parsed.timestamp;
        const ts =
            typeof rawTs === "string" || typeof rawTs === "number"
                ? new Date(rawTs).getTime()
                : now;

        return {
            value: Number.isFinite(numericValue) ? numericValue : null,
            ts: Number.isFinite(ts) ? ts : now,
        };
    } catch {
        const n = Number(raw);
        return { value: Number.isFinite(n) ? n : null, ts: now };
    }
}

function normalizeHistoryRows(rows: HistoryApiResponse["data"] = []): ChartPoint[] {
    return rows
        .map((row) => {
            const tsRaw = row.ts ?? Date.now();
            const ts = new Date(tsRaw).getTime();
            const value =
                typeof row.value === "number"
                    ? row.value
                    : typeof row.value === "string"
                        ? Number(row.value)
                        : NaN;

            if (!Number.isFinite(ts) || !Number.isFinite(value)) return null;

            return {
                ts,
                value,
                timeLabel: row.timeLabel || formatTimeLabel(new Date(ts)),
            };
        })
        .filter((item): item is ChartPoint => item !== null)
        .sort((a, b) => a.ts - b.ts);
}

export default function RealtimeMqttLineChart({
    brokerUrl,
    topic,
    username,
    password,
    clientId,
    title = "Realtime MQTT Chart",
    maxPoints = 120,
    windowMinutes = 10,
    height = 320,
    yDomain = ["auto", "auto"],
    lineName = "Value",
    historyBaseUrl,
}: RealtimeMqttLineChartProps) {
    const [data, setData] = useState<ChartPoint[]>([]);
    const [status, setStatus] = useState("disconnected");
    const [mode, setMode] = useState<ChartMode>("realtime");
    const [loadingHistory, setLoadingHistory] = useState(false);
    const clientRef = useRef<MqttClient | null>(null);

    useEffect(() => {
        const id = clientId || `web_${Math.random().toString(16).slice(2, 10)}`;

        const client = mqtt.connect(brokerUrl, {
            clientId: id,
            username,
            password,
            reconnectPeriod: 1000,
            connectTimeout: 5000,
            clean: true,
        });

        clientRef.current = client;

        client.on("connect", () => {
            setStatus("connected");
            client.subscribe(topic, { qos: 0 }, (err) => {
                if (err) {
                    console.error("Subscribe error:", err);
                }
            });
        });

        client.on("reconnect", () => {
            setStatus("reconnecting");
        });

        client.on("close", () => {
            setStatus("disconnected");
        });

        client.on("error", (err) => {
            console.error("MQTT error:", err);
            setStatus("error");
        });

        client.on("message", (_topic, message) => {
            if (mode !== "realtime") return;

            const raw = message.toString();
            const parsed = parsePayload(raw);

            if (parsed.value === null) return;

            const point: ChartPoint = {
                timeLabel: formatTimeLabel(new Date(parsed.ts)),
                value: parsed.value,
                ts: parsed.ts,
            };

            setData((prev) => {
                const cutoff = Date.now() - windowMinutes * 60 * 1000;
                const merged = [...prev, point].filter((item) => item.ts >= cutoff);

                if (merged.length > maxPoints) {
                    return merged.slice(merged.length - maxPoints);
                }

                return merged;
            });
        });

        return () => {
            client.end(true);
            clientRef.current = null;
        };
    }, [brokerUrl, topic, username, password, clientId, maxPoints, windowMinutes, mode]);

    useEffect(() => {
        if (mode === "realtime") return;
        if (!historyBaseUrl) return;

        const controller = new AbortController();

        const loadHistory = async () => {
            try {
                setLoadingHistory(true);

                const url =
                    `${historyBaseUrl}/api/history?topic=${encodeURIComponent(topic)}&range=${mode}`;

                const res = await fetch(url, { signal: controller.signal });
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                }

                const json: HistoryApiResponse = await res.json();
                setData(normalizeHistoryRows(json.data));
            } catch (err) {
                if ((err as Error).name !== "AbortError") {
                    console.error("Load history error:", err);
                }
            } finally {
                setLoadingHistory(false);
            }
        };

        loadHistory();

        return () => controller.abort();
    }, [mode, topic, historyBaseUrl]);

    const latestValue = useMemo(() => {
        if (!data.length) return "-";
        return data[data.length - 1].value;
    }, [data]);

    const myStyle: React.CSSProperties = {
        width: "100%",
        height,
        background: "rgba(255,255,255,0.02)",   
        marginLeft: -8 ,
        marginRight: 0,
};

    return (
        <div
            style={{
                width: "100%",
                background: "rgba(255,255,255,0.02)",
                borderRadius: 12,
                padding: 5,
                boxShadow: "0 2px 10px rgba(0,0,0,0.08)",
                color: "white"
            }}
        >
            <div
                style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 12,
                    gap: 2,
                    flexWrap: "wrap",
                }}
            >
                <div>
                    <div style={{ fontSize: 18, fontWeight: 700 }}>{title}</div>
                    <div style={{ fontSize: 13, color: "#ffffff" }}>Topic: {topic}</div>
                </div>

                <div style={{ display: "flex", gap: 16, fontSize: 14, flexWrap: "wrap" }}>
                    <div>
                        <b>Status:</b> {status}
                    </div>
                    <div>
                        <b>Mode:</b> {mode}
                    </div>
                    <div>
                        <b>Latest:</b> {String(latestValue)} p/m
                    </div>
                </div>
            </div>

            <div style={myStyle}>
                <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                        data={data}
                        margin={{ top: 8, right: 16, left: 0, bottom: 10 }}
                    >
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis
                            dataKey="timeLabel"
                            angle={-90}
                            textAnchor="end"
                            interval="preserveStartEnd"
                            height={70}
                            tickMargin={30}
                            tick={{ fill: "#ffffff" }}
                        />
                        <YAxis 
                            domain={yDomain} 
                            tick={{ fill: "#ffffff" }}
                        />
                        <Tooltip
                            contentStyle={{
                                background: "rgba(20,20,20,0.95)",
                                border: "1px solid rgba(255,255,255,0.08)",
                                borderRadius: 8,
                                color: "#fff",
                            }}
                        />
                        <Line
                            type="monotone"
                            dataKey="value"
                            name={lineName}
                            dot={false}
                            isAnimationActive={false}
                            strokeWidth={2}
                        />
                    </LineChart>
                </ResponsiveContainer>
            </div>
            <div style={{ display: "flex", gap: 8, }}>
                <button
                    onClick={() => setMode("realtime")}
                    style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        border: "1px solid #ccc",
                        background: mode === "realtime" ? "#1677ff" : "#f3f3f3",
                        color: mode === "realtime" ? "#fff" : "#000",
                        cursor: "pointer",
                    }}
                >
                    Realtime
                </button>

                <button
                    onClick={() => setMode("1h")}
                    style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        border: "1px solid #ccc",
                        background: mode === "1h" ? "#1677ff" : "#f3f3f3",
                        color: mode === "1h" ? "#fff" : "#000",
                        cursor: "pointer",
                    }}
                >
                    1H
                </button>

                <button
                    onClick={() => setMode("6h")}
                    style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        border: "1px solid #ccc",
                        background: mode === "6h" ? "#1677ff" : "#f3f3f3",
                        color: mode === "6h" ? "#fff" : "#000",
                        cursor: "pointer",
                    }}
                >
                    6H
                </button>

                <button
                    onClick={() => setMode("12h")}
                    style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        border: "1px solid #ccc",
                        background: mode === "12h" ? "#1677ff" : "#f3f3f3",
                        color: mode === "12h" ? "#fff" : "#000",
                        cursor: "pointer",
                    }}
                >
                    12H
                </button>

                <button
                    onClick={() => setMode("24h")}
                    style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        border: "1px solid #ccc",
                        background: mode === "24h" ? "#1677ff" : "#f3f3f3",
                        color: mode === "24h" ? "#fff" : "#000",
                        cursor: "pointer",
                    }}
                >
                    24H
                </button>
            </div>


            {loadingHistory && (
                <div style={{ marginTop: 10, fontSize: 13, color: "#666" }}>
                    Loading history...
                </div>
            )}
        </div>
    );
}