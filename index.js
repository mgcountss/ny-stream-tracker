import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import youtubesearchapi from "youtube-search-api";

const app = express();
const PORT = 3000;

const CACHE_FILE = "./videoCache.json";
const TERMS_FILE = "./searchTerms.json";
const BLACKLIST_FILE = "./blacklist.json";
const HISTORY_DIR = "./history";

// Ensure history folder exists
if (!fs.existsSync(HISTORY_DIR)) {
    fs.mkdirSync(HISTORY_DIR);
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(process.cwd(), "public")));

app.get("/", (req, res) => {
    res.sendFile(path.join(process.cwd(), "public", "index.html"));
});

// -------------------- Loaders --------------------

let searchTerms = [];
let termIndex = 0;
let intervalCount = 0;
const videoMap = new Map();
let blacklist = new Set();

function loadSearchTerms() {
    try {
        const raw = JSON.parse(fs.readFileSync(TERMS_FILE, "utf-8"));
        if (Array.isArray(raw.terms)) searchTerms = raw.terms;
    } catch { }
}

function loadBlacklist() {
    try {
        const raw = JSON.parse(fs.readFileSync(BLACKLIST_FILE, "utf-8"));
        if (Array.isArray(raw.videoIds)) blacklist = new Set(raw.videoIds);
    } catch { }
}

loadSearchTerms();
loadBlacklist();

// -------------------- Cache --------------------

if (fs.existsSync(CACHE_FILE)) {
    try {
        const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf-8"));
        for (const [id, data] of Object.entries(raw)) {
            if (!blacklist.has(id)) videoMap.set(id, data);
        }
    } catch { }
}

function saveCache() {
    const obj = Object.fromEntries(videoMap);
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj, null, 2));
}

function pruneStaleVideos() {
    for (const [id, data] of videoMap) {
        if (intervalCount - data.lastSeenInterval >= 1) videoMap.delete(id);
    }
}

function enforceBlacklist() {
    for (const id of blacklist) if (videoMap.has(id)) videoMap.delete(id);
}

// -------------------- History Tracking --------------------

function recordHistory(videoId, item) {
    const historyFile = path.join(HISTORY_DIR, `${videoId}.json`);

    let history = [];
    if (fs.existsSync(historyFile)) {
        try {
            history = JSON.parse(fs.readFileSync(historyFile, "utf-8"));
        } catch (err) {
            console.error(`Failed to parse history for ${videoId}:`, err.message);
        }
    }

    const lastEntry = history[history.length - 1];

    // Safely parse live viewers to number
    let viewersNum = null;
    if (item.viewers !== undefined && item.viewers !== null) {
        const viewersStr = item.viewers.toString().replace(/,/g, '');
        const parsed = parseInt(viewersStr, 10);
        if (!isNaN(parsed)) viewersNum = parsed;
    }

    if (!lastEntry || lastEntry.title !== item.title || lastEntry.viewers !== viewersNum) {
        history.push({
            timestamp: new Date().toISOString(),
            title: item.title,
            viewers: viewersNum
        });
        try {
            fs.writeFileSync(historyFile, JSON.stringify(history, null, 2));
        } catch (err) {
            console.error(`Failed to write history for ${videoId}:`, err.message);
        }
    }
}

// -------------------- Fetch --------------------

async function updateVideos(term) {
    try {
        const results = await youtubesearchapi.GetListByKeyword(term, false, 20);
        if (!results?.items) return;

        for (const item of results.items) {
            const videoId = item?.id;
            if (!videoId || blacklist.has(videoId)) continue;

            const existing = videoMap.get(videoId);
            videoMap.set(videoId, {
                item,
                lastSeenInterval: intervalCount
            });

            // Track history
            recordHistory(videoId, item);
        }
    } catch (err) {
        console.error("YouTube search failed:", err.message);
    }
}

// -------------------- Loop --------------------

setInterval(async () => {
    if (searchTerms.length === 0) return;
    const term = searchTerms[termIndex];
    await updateVideos(term);

    termIndex++;
    if (termIndex >= searchTerms.length) {
        termIndex = 0;
        intervalCount++;

        loadSearchTerms();
        loadBlacklist();
        loadSearchTerms();
        enforceBlacklist();
        pruneStaleVideos();
        saveCache();
        removeBlacklistedVideos();
    }
}, 5000);

function removeBlacklistedVideos() {
    for (const videoId of blacklist) {
        // Remove from main map
        if (videoMap.has(videoId)) videoMap.delete(videoId);

        // Remove history file
        const historyFile = path.join(HISTORY_DIR, `${videoId}.json`);
        if (fs.existsSync(historyFile)) {
            try {
                fs.unlinkSync(historyFile);
                console.log(`Removed blacklisted history for ${videoId}`);
            } catch (err) {
                console.error(`Failed to remove history for ${videoId}:`, err.message);
            }
        }
    }
}

removeBlacklistedVideos();
// -------------------- API --------------------

app.get("/api/results", (req, res) => {
    res.json({ items: Array.from(videoMap.values()).map(v => v.item) });
});

app.get("/api/terms", (req, res) => {
    const raw = JSON.parse(fs.readFileSync(TERMS_FILE, "utf-8"));
    res.json(raw);
});

// New history route
app.get("/api/history/:video_id", (req, res) => {
    const historyFile = path.join(HISTORY_DIR, `${req.params.video_id}.json`);
    if (!fs.existsSync(historyFile)) return res.status(404).json({ error: "No history found" });

    const history = JSON.parse(fs.readFileSync(historyFile, "utf-8"));
    res.json(history);
});

app.listen(PORT, "0.0.0.0", () => {
    console.log(`Backend running at http://localhost:${PORT}`);
});