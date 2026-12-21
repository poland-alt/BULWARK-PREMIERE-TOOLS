// Bulwark Vertical Reformat - "Reformat to 9x16".
// Copies the active 16x9 sequence into a 1080x1920 sequence and applies the Bulwark vertical layout.
// The original sequence is never changed. Runs inside Premiere Pro (ExtendScript, ES3).
$.bulwark = $.bulwark || {};

// House values, measured from the finished TNL vertical sequences and the 9x16 frame PNGs.
$.bulwark.vert = {
    width: 1080,
    height: 1920,
    speakerPos: [0.5, 0.26],          // camera in the top window of the 2-up frame (scale left as it was)
    backgroundPos: [0.5, 0.78],       // "Background - Light" behind the media in the bottom window
    mediaPos: [0.5, 0.754],           // centre of the bottom window (y 977-1919)
    mediaMaxW: 994,                   // media is fitted inside this box in the bottom window
    mediaMaxH: 800,
    mediaFallbackFactor: 0.6,         // used only when Premiere will not report the media's pixel size
    // stacked layouts: centre of each window as a fraction of 1920, and the picture height that just covers a window
    rows3: [0.1604, 0.4974, 0.8370],  // 3-UP and PIP frames (windows ~0-608 / 640-1263 / 1296-1919)
    rowH3: 648,
    stackScale3: 66,                  // % scale of a 1080-high camera in a 3-row stack (cropped back to the row)
    rows2: [0.2458, 0.7542],          // 2-up frame (windows 0-944 / 977-1919)
    rowH2: 950,
    midMediaMaxW: 1000,               // media in the middle window of the 3-UP / PIP frame
    midMediaMaxH: 540,
    pipX: [0.2528, 0.7676],           // bottom-left and bottom-right windows of the PIP frame
    pipEdge: [561, 564],              // x (px) where the bottom-left window ends and the bottom-right window starts
    pipCrop: [25, 27],                // % cropped off the inner edge of the bottom-left / bottom-right camera
    faceSamples: 5,                   // frames looked at per camera when centring people on their faces
    blurAmount: 20,                   // Gaussian Blur on the copy that fills the frame behind a full-screen image
    blurEdge: 0,                      // Gaussian Blur "Edge Behavior": 0 keeps the blurred copy solid to its edges (1, the default, fades out)
    framesBin: "9x16 Frames",
    vertBin: "SOCIAL CLIPS 9X16",      // where each new vertical recut is filed
    endCards169Bin: "16x9 END CARDS",
    endCards916Bin: "9x16 SOCIAL END CARDS",
    // show bin -> start of its 9x16 end card name (letters only), where the names don't line up on their own
    showEndCards: { "9x16 Reciepts": "RECEIPTS", "9x16 TNL": "NEXTLEVEL" },
    removeNames: /^(logo overlay|16x9 watermark)/i,
    backgroundNames: /background/i,
    stillExt: /\.(png|jpe?g|tiff?|psd|gif|webp|bmp|heic)$/i
};

(function () {
    var CFG = $.bulwark.vert;
    var EPS = 0.02; // seconds

    function findBin(parent, name) {
        if (!parent || !parent.children) return null;
        for (var i = 0; i < parent.children.numItems; i++) {
            var c = parent.children[i];
            if (c.type === ProjectItemType.BIN) {
                if (c.name === name) return c;
                var hit = findBin(c, name);
                if (hit) return hit;
            }
        }
        return null;
    }
    // Like findBin, but ignores case and a trailing "S" ("9x16 SOCIAL END CARD" or "...END CARDS").
    function findBinLike(parent, name) {
        var want = String(name).toUpperCase().replace(/S$/, "");
        if (!parent || !parent.children) return null;
        for (var i = 0; i < parent.children.numItems; i++) {
            var c = parent.children[i];
            if (c.type === ProjectItemType.BIN) {
                if (String(c.name).toUpperCase().replace(/\s+$/, "").replace(/S$/, "") === want) return c;
                var hit = findBinLike(c, name);
                if (hit) return hit;
            }
        }
        return null;
    }
    function firstItemStarting(bin, prefix) {   // searches sub-bins too
        for (var i = 0; i < bin.children.numItems; i++) {
            var c = bin.children[i];
            if (c.type === ProjectItemType.BIN) { var hit = firstItemStarting(c, prefix); if (hit) return hit; }
            else if (String(c.name).toUpperCase().indexOf(prefix) === 0) return c;
        }
        return null;
    }
    function isIn(bin, item) {
        if (!bin || !item) return false;
        for (var i = 0; i < bin.children.numItems; i++) {
            var c = bin.children[i];
            if (c.type === ProjectItemType.BIN ? isIn(c, item) : c.nodeId === item.nodeId) return true;
        }
        return false;
    }
    // ---- finding the 9x16 frames, however the project's bins are named ----
    // A frame file is a still named for its layout: "9x16 2-up TNL.png", "9x16 3-UP TNL.png", "3-PERSON VERT PIP TNL.png".
    var RE_2UP = /(^|[^0-9a-z])2\s*[-_ ]?\s*up/i, RE_3UP = /(^|[^0-9a-z])3\s*[-_ ]?\s*up/i, RE_PIP = /PIP/i;
    function isFrameFile(item) {
        var n = String(item.name);
        if (item.type === ProjectItemType.BIN || !CFG.stillExt.test(n)) return false;
        if (/16\s*[x:]\s*9/i.test(n) && !/9\s*[x:]\s*16/i.test(n)) return false;       // a 16x9 frame is not one of these
        return RE_2UP.test(n) || RE_3UP.test(n) || RE_PIP.test(n);
    }
    function squash(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
    // The frame of one kind ("2up", "3up", "pip") in a show's bin. Names are read loosely: "2-up", "2 up", "2up", "2_UP".
    // A frame the editor picked by name in the panel wins over whatever the bins hold. $.bulwark._pick: { "2up": nodeId, ... }
    function itemById(parent, id) {
        for (var i = 0; i < parent.children.numItems; i++) {
            var c = parent.children[i];
            if (c.nodeId === id) return c;
            if (c.type === ProjectItemType.BIN) { var h = itemById(c, id); if (h) return h; }
        }
        return null;
    }
    function pickedFrame(kind) {
        var p = $.bulwark._pick;
        return p && p[kind] ? itemById(app.project.rootItem, p[kind]) : null;
    }
    // The only still in a show's bin, when the bin holds exactly one ("PressPass Frame (1).png"): that show's 2-up frame.
    function loneStill(bin) {
        var one = null;
        for (var i = 0; i < bin.children.numItems; i++) {
            var c = bin.children[i];
            if (c.type === ProjectItemType.BIN || !CFG.stillExt.test(String(c.name))) continue;
            if (one) return null;
            one = c;
        }
        if (one && (RE_PIP.test(one.name) || RE_3UP.test(one.name))) return null;   // named for another layout: not a 2-up
        return one;
    }
    // A still kept in a bin under "9x16 Frames" is a frame whatever it is called ("BREAKDOWN (1).png").
    function namedFrame(item) {
        if (item.type === ProjectItemType.BIN || !CFG.stillExt.test(String(item.name))) return false;
        var parts = String(item.treePath || "").split(/[\\\/]/), want = squash(CFG.framesBin);
        for (var i = 0; i < parts.length - 1; i++) if (squash(parts[i]) === want) return true;
        return false;
    }
    function isAFrame(item) { return !!item && (isFrameFile(item) || namedFrame(item) || (function () { var p = $.bulwark._pick || {}; for (var k in p) if (p[k] === item.nodeId) return true; return false; })()); }
    // "<2-up node id>", "<3-UP node id>", "<PIP node id>" ("" = find it automatically).
    $.bulwark.pickFrames = function (a, b, c) { $.bulwark._pick = { "2up": String(a || ""), "3up": String(b || ""), "pip": String(c || "") }; return "OK"; };
    // Every still image in the project, for the pick lists: "OK|<node id>~<name>~<bin path>|...", frame-like names first.
    $.bulwark.listStills = function () {
        try {
            var out = [];
            (function walk(parent, path) {
                for (var i = 0; i < parent.children.numItems; i++) {
                    var c = parent.children[i];
                    if (c.type === ProjectItemType.BIN) { walk(c, path ? path + " / " + c.name : c.name); continue; }
                    if (CFG.stillExt.test(String(c.name))) out.push({ id: c.nodeId, name: String(c.name).replace(/[|~]/g, " "), path: path.replace(/[|~]/g, " "), f: isFrameFile(c) ? 0 : 1 });
                }
            })(app.project.rootItem, "");
            out.sort(function (x, y) { return (x.f - y.f) || (x.name < y.name ? -1 : (x.name > y.name ? 1 : 0)); });
            var rows = [];
            for (var k = 0; k < out.length && k < 400; k++) rows.push(out[k].id + "~" + out[k].name + "~" + out[k].path);
            return "OK|" + rows.join("|");
        } catch (err) { return "ERR|" + String(err); }
    };
    function frameIn(showBin, kind) {
        var pk = pickedFrame(kind);
        if (pk) return pk;
        if (!showBin) return null;
        if (kind === "pip") return childMatching(showBin, RE_PIP);
        if (kind === "2up") return childMatching(showBin, RE_2UP) || loneStill(showBin);    // a show with a single frame file: that is its 2-up
        return childMatching(showBin, /^9x16\s*3\s*[-_ ]?\s*up/i) || (function () {       // any other 3-up that is not the PIP frame
            for (var i = 0; i < showBin.children.numItems; i++) { var c = showBin.children[i]; if (c.type !== ProjectItemType.BIN && RE_3UP.test(c.name) && !RE_PIP.test(c.name)) return c; }
            return null;
        })();
    }
    // Where the shows' frames are: { bin, shows: [bin, ...], how }.
    //   1. the bin named "9x16 Frames": every sub-bin with something in it is a show (as it has always been);
    //   2. a bin named much like it ("9X16 FRAMES", "Frames 9x16", "Vertical Frames", "9x16 Frame Assets"...);
    //   3. no such bin: wherever the frame files themselves are. Each bin holding frame files is a show, and the
    //      bin with the most of those inside it is taken as the frames bin.
    function locateFrames(only) {                  // only: "like" or "files" skips the earlier steps (for checking)
        var all = [];                                 // every bin: { bin, parent, frames: frame files directly in it }
        (function walk(parent) {
            for (var i = 0; i < parent.children.numItems; i++) {
                var c = parent.children[i];
                if (c.type !== ProjectItemType.BIN) continue;
                var n = 0;
                for (var j = 0; j < c.children.numItems; j++) if (isFrameFile(c.children[j])) n++;
                all.push({ bin: c, parent: parent, frames: n });
                walk(c);
            }
        })(app.project.rootItem);
        function subBins(bin, needFrames) {
            var out = [];
            for (var i = 0; i < all.length; i++) if (all[i].parent.nodeId === bin.nodeId && (needFrames ? all[i].frames : all[i].bin.children.numItems)) out.push(all[i].bin);
            return out;
        }
        // Every bin named "9x16 Frames", exactly or but for capitals, spacing or punctuation ("9X16 FRAMES",
        // "9x16-Frames"). A project can hold more than one (an old copy of the assets beside the current one), so
        // the shows of all of them are listed together; a show found twice is taken from the bin with more in it.
        var i, j, want = squash(CFG.framesBin), named = null, seen = {};
        for (i = 0; !only && i < all.length; i++) {
            if (squash(all[i].bin.name) !== want) continue;
            var subs = subBins(all[i].bin, false);
            if (!subs.length) continue;
            if (!named) named = { bin: all[i].bin, shows: [], how: "name", most: 0 };
            if (subs.length > named.most) { named.most = subs.length; named.bin = all[i].bin; }
            for (j = 0; j < subs.length; j++) {
                var key = squash(subs[j].name), at = seen[key];
                if (at === undefined) { seen[key] = named.shows.length; named.shows.push(subs[j]); }
                else if (subs[j].children.numItems > named.shows[at].children.numItems) named.shows[at] = subs[j];
            }
        }
        if (named) return named;
        var best = null;
        for (i = 0; only !== "files" && i < all.length; i++) {
            var k = squash(all[i].bin.name);
            if (!/frame/.test(k) || !(/9x16|916|vert|social/.test(k)) || /16x9/.test(k.replace(/9x16/g, ""))) continue;
            var sh = subBins(all[i].bin, true);
            if (sh.length && (!best || sh.length > best.shows.length)) best = { bin: all[i].bin, shows: subBins(all[i].bin, false), n: sh.length, how: "like" };
        }
        if (best) return best;
        var byParent = {}, top = null;
        for (i = 0; i < all.length; i++) {
            if (!all[i].frames) continue;
            var id = all[i].parent.nodeId, g = byParent[id] || (byParent[id] = { bin: all[i].parent, shows: [], how: "files" });
            g.shows.push(all[i].bin);
            if (!top || g.shows.length > top.shows.length) top = g;
        }
        if (top) return top;
        // frame files lying loose at the top of the project (no bins at all), or frames picked by name in the panel:
        // the project itself stands in for the show
        var root = app.project.rootItem, loose = 0, pk = $.bulwark._pick || {};
        for (i = 0; i < root.children.numItems; i++) if (isFrameFile(root.children[i])) loose++;
        if (loose || pk["2up"] || pk["3up"] || pk["pip"]) return { bin: root, shows: [root], how: loose ? "loose files" : "picked" };
        return null;
    }
    // What was found, for checking a project: "OK|<how>|<frames bin>|<show>: <2-up> / <3-UP> / <PIP>|..."
    $.bulwark.findFrames = function (only) {
        try {
            var f = locateFrames(only || ""), out = [];
            if (!f || !f.shows.length) return "ERR|" + noFrames();
            function nm(x) { return x ? x.name : "none"; }
            for (var i = 0; i < f.shows.length; i++) out.push(f.shows[i].name + ": " + nm(frameIn(f.shows[i], "2up")) + " / " + nm(frameIn(f.shows[i], "3up")) + " / " + nm(frameIn(f.shows[i], "pip")));
            return "OK|" + f.how + "|" + f.bin.name + "|" + out.join("|");
        } catch (err) { return "ERR|" + String(err); }
    };
    // Names the project that was searched: with two projects open, Premiere hands the panel whichever is in front,
    // and that may not be the one holding the frames.
    function noFrames() {
        var proj = ""; try { proj = String(app.project.name).replace(/\.prproj$/i, ""); } catch (e) {}
        return "No 9x16 frames were found in " + (proj ? "the project \"" + proj + "\"" : "this project") + ". The panel looks for a bin named \"" + CFG.framesBin + "\" with a bin per show inside it, or failing that for any frame files named like \"9x16 2-up TNL.png\", \"9x16 3-UP TNL.png\" or \"3-PERSON VERT PIP TNL.png\". Import the frames (BULWARK VIDEO ASSETS > 9x16 Assets) and press Refresh names, or pick the frame files by name under Options." + (app.projects && app.projects.numProjects > 1 ? " More than one project is open: click into the one that holds the frames first." : "");
    }
    function showBinNamed(found, name) {
        var i, want = squash(name);
        for (i = 0; i < found.shows.length; i++) if (found.shows[i].name === name) return found.shows[i];
        for (i = 0; i < found.shows.length; i++) if (squash(found.shows[i].name) === want) return found.shows[i];
        return null;
    }
    // A bin by the words in its name, when it is not named exactly as expected ("9x16 End Cards - Social", "END CARDS 16x9").
    function findBinWith(parent, must, mustNot) {
        if (!parent || !parent.children) return null;
        for (var i = 0; i < parent.children.numItems; i++) {
            var c = parent.children[i];
            if (c.type !== ProjectItemType.BIN) continue;
            var k = squash(c.name), ok = true;
            for (var m = 0; m < must.length; m++) if (k.indexOf(must[m]) < 0) ok = false;
            if (ok && mustNot && k.replace(new RegExp(must[0], "g"), "").indexOf(mustNot) >= 0) ok = false;
            if (ok) return c;
            var hit = findBinWith(c, must, mustNot);
            if (hit) return hit;
        }
        return null;
    }
    function childMatching(bin, re) {
        if (!bin) return null;
        for (var i = 0; i < bin.children.numItems; i++) {
            var c = bin.children[i];
            if (c.type !== ProjectItemType.BIN && re.test(c.name)) return c;
        }
        return null;
    }
    function seqFor(item) {
        if (!item) return null;
        var isSeq = false;
        try { isSeq = item.isSequence(); } catch (e) {}
        if (!isSeq) return null;
        for (var i = 0; i < app.project.sequences.numSequences; i++) {
            var s = app.project.sequences[i];
            if (s.projectItem && s.projectItem.nodeId === item.nodeId) return s;
        }
        return null;
    }
    function pixelSize(item) {
        var s = seqFor(item);
        if (s) return [s.frameSizeHorizontal, s.frameSizeVertical];
        try {
            var m = /VideoInfo>\s*(\d+)\s*x\s*(\d+)/.exec(item.getProjectMetadata());
            if (m) return [parseInt(m[1], 10), parseInt(m[2], 10)];
        } catch (e) {}
        return null;
    }
    function populatedTracks(seq) {
        var n = 0;
        for (var t = 0; t < seq.videoTracks.numTracks; t++) if (seq.videoTracks[t].clips.numItems) n++;
        return n;
    }
    function motion(clip) {
        try {
            for (var i = 0; i < clip.components.numItems; i++) {
                var c = clip.components[i];
                if (c.matchName === "AE.ADBE Motion" || c.displayName === "Motion") return c;
            }
        } catch (e) {}
        return null;
    }
    function prop(comp, name) {
        if (!comp) return null;
        for (var i = 0; i < comp.properties.numItems; i++) if (comp.properties[i].displayName === name) return comp.properties[i];
        return null;
    }
    function getScale(clip) { var p = prop(motion(clip), "Scale"); return p ? Number(p.getValue()) : 100; }
    function setScale(clip, v) { var p = prop(motion(clip), "Scale"); if (p) p.setValue(v, true); }
    function getPos(clip) { var p = prop(motion(clip), "Position"); try { var v = p ? p.getValue() : null; return v && v.length === 2 ? [Number(v[0]), Number(v[1])] : null; } catch (e) { return null; } }
    function setPos(clip, xy) { var p = prop(motion(clip), "Position"); if (p) p.setValue([xy[0], xy[1]], true); }
    function setCrop(clip, l, t, r, b) {   // Motion's built-in crop, in percent
        var m = motion(clip), names = ["Crop Left", "Crop Top", "Crop Right", "Crop Bottom"], vals = [l, t, r, b];
        var hasMotionCrop = !!prop(m, names[0]);
        for (var i = 0; i < 4; i++) { var p = prop(m, names[i]); if (p) p.setValue(vals[i], true); }
        // A separate Crop effect (e.g. "Crop (Legacy)") from the 16x9 edit would stack on top of Motion's crop,
        // so clear it; if this Premiere has no crop in Motion, put the values there instead.
        var sides = ["Left", "Top", "Right", "Bottom"];
        try {
            for (var k = 0; k < clip.components.numItems; k++) {
                var c = clip.components[k];
                if (c === m || !(/crop/i.test(c.displayName) || /crop/i.test(c.matchName))) continue;
                for (var j = 0; j < 4; j++) { var q = prop(c, sides[j]); if (q) q.setValue(hasMotionCrop ? 0 : vals[j], true); }
            }
        } catch (e) {}
    }
    function time(sec) { var t = new Time(); t.seconds = sec; return t; }
    function tc(sec) {
        var m = Math.floor(sec / 60), s = Math.floor(sec - m * 60);
        return m + ":" + (s < 10 ? "0" : "") + s;
    }
    function isGraphic(clip) {
        var mgt = null;
        try { mgt = clip.getMGTComponent(); } catch (e) {}
        return !!mgt || !clip.projectItem;
    }

    // A camera inside a wide nest: a video file, or a horizontal nested sequence (camera nest / multicam).
    // Graphics, stills and vertical nests are not cameras.
    function isCameraClip(clip) {
        if (isGraphic(clip) || CFG.stillExt.test(String(clip.name))) return false;
        var s = seqFor(clip.projectItem);
        return !s || s.frameSizeHorizontal >= s.frameSizeVertical;
    }

    // The frame rate of the footage a sequence is cut from: the rate that most of its video (by time on the
    // timeline) was shot at, looking inside nests. Stills and graphics do not count. 0 if it cannot be told.
    function footageRate(seq) {
        var byRate = {}, fileRate = {}, seen = {};
        (function walk(sq, depth, weight) {
            if (seen[sq.sequenceID] || depth > 4) return;
            seen[sq.sequenceID] = true;
            for (var t = 0; t < sq.videoTracks.numTracks; t++) {
                var cl = sq.videoTracks[t].clips;
                for (var c = 0; c < cl.numItems; c++) {
                    var it = cl[c].projectItem;
                    if (!it || cl[c].disabled || CFG.stillExt.test(String(cl[c].name))) continue;
                    var inner = seqFor(it), dur = (cl[c].end.seconds - cl[c].start.seconds) * weight;
                    if (inner) { walk(inner, depth + 1, weight); continue; }
                    var r = fileRate[it.nodeId];
                    if (r === undefined) { r = 0; try { r = Number(it.getFootageInterpretation().frameRate) || 0; } catch (e) {} fileRate[it.nodeId] = r; }
                    if (r < 10 || r > 121) continue;
                    var key = String(Math.round(r * 100) / 100);
                    byRate[key] = (byRate[key] || 0) + dur;
                }
            }
        })(seq, 0, 1);
        var best = 0, bestDur = 0;
        for (var k in byRate) if (byRate[k] > bestDur) { bestDur = byRate[k]; best = Number(k); }
        return best;
    }
    // Sets a sequence to the frame rate of its footage (a 23.976 sequence holding 30 fps cameras drops frames).
    // Cuts move to the nearest frame of the new rate, under half a frame. Returns a line for the report, or "".
    $.bulwark.matchRate = function (seq) {
        try {
            var TICKS = 254016000000, now = TICKS / Number(seq.timebase), want = footageRate(seq);
            if (!want || Math.abs(now - want) < 0.01) return "";
            var whole = Math.round(want), ntsc = Math.abs(want - whole / 1.001) < 0.01;
            var st = seq.getSettings(), fr = new Time();
            fr.ticks = String(ntsc ? TICKS * 1001 / (whole * 1000) : Math.round(TICKS / want));
            st.videoFrameRate = fr;
            seq.setSettings(st);
            function show(f) { return String(Math.round(f * 1000) / 1000); }
            if (Math.abs(TICKS / Number(seq.timebase) - want) > 0.01) return "";
            return "\"" + seq.name + "\" set to " + show(want) + " fps to match its footage (was " + show(now) + ").";
        } catch (e) { return ""; }
    };
    function newSequenceFromClone(src, name) {
        var before = {}, i;
        for (i = 0; i < app.project.sequences.numSequences; i++) before[app.project.sequences[i].sequenceID] = true;
        src.clone();
        for (i = 0; i < app.project.sequences.numSequences; i++) {
            var s = app.project.sequences[i];
            if (!before[s.sequenceID]) {
                s.name = name;
                var st = s.getSettings();
                st.videoFrameWidth = CFG.width; st.videoFrameHeight = CFG.height;
                s.setSettings(st);
                return s;
            }
        }
        return null;
    }
    function seqNamed(name) {
        for (var i = 0; i < app.project.sequences.numSequences; i++) if (app.project.sequences[i].name === name) return app.project.sequences[i];
        return null;
    }
    function audioKeys(seq) {
        var m = {};
        for (var a = 0; a < seq.audioTracks.numTracks; a++) {
            var at = seq.audioTracks[a];
            for (var b = 0; b < at.clips.numItems; b++) m[a + "/" + at.clips[b].start.ticks + "/" + at.clips[b].name] = true;
        }
        return m;
    }
    function removeNewAudio(seq, had) {
        for (var a = 0; a < seq.audioTracks.numTracks; a++) {
            var at = seq.audioTracks[a];
            for (var b = at.clips.numItems - 1; b >= 0; b--) {
                var ac = at.clips[b];
                if (!had[a + "/" + ac.start.ticks + "/" + ac.name]) ac.remove(false, false);
            }
        }
    }
    // Puts a project item on a video track without its sound. Premiere drops the sound on the audio tracks too, over
    // whatever is there (it once cut the head off a music clip, which then looked new and was deleted), so the sound
    // is aimed at audio tracks that are empty for that stretch and then removed.
    // Returns the new video clip, or null.
    function overwriteVideo(seq, vt, item, s, e) {
        var had = audioKeys(seq), af = -1, a, c, tr = seq.videoTracks[vt], put = null;
        for (a = seq.audioTracks.numTracks - 1; a >= 0; a--) {
            var ac = seq.audioTracks[a].clips, busy = false;
            for (c = 0; c < ac.numItems; c++) if (ac[c].start.seconds < e - EPS && ac[c].end.seconds > s + EPS) { busy = true; break; }
            if (busy) break;
            af = a;
        }
        function find() { for (var k = 0; k < tr.clips.numItems; k++) if (Math.abs(tr.clips[k].start.seconds - s) < EPS && tr.clips[k].projectItem && tr.clips[k].projectItem.nodeId === item.nodeId) return tr.clips[k]; return null; }
        if (af >= 0) { try { seq.overwriteClip(item, time(s), vt, af); } catch (e1) {} put = find(); }
        if (!put) { tr.overwriteClip(item, time(s)); put = find(); }
        removeNewAudio(seq, had);
        return put;
    }
    function firstFreeTrack(seq, from, s, e) {
        for (var x = from; x < seq.videoTracks.numTracks; x++) {
            var cl = seq.videoTracks[x].clips, busy = false;
            for (var y = 0; y < cl.numItems; y++) if (cl[y].start.seconds < e - EPS && cl[y].end.seconds > s + EPS) { busy = true; break; }
            if (!busy) return x;
        }
        try {
            app.project.openSequence(seq.sequenceID);
            app.enableQE();
            var n0 = seq.videoTracks.numTracks;
            qe.project.getActiveSequence().addTracks(1, n0, 0, 0, 0, 0, 0);
            if (seq.videoTracks.numTracks > n0) return n0;
        } catch (e2) {}
        return -1;
    }
    function placeStill(seq, item, trackIdx, s, e) {
        var ft = seq.videoTracks[trackIdx];
        ft.overwriteClip(item, time(s));
        for (var c = 0; c < ft.clips.numItems; c++) {
            if (Math.abs(ft.clips[c].start.seconds - s) < EPS) { ft.clips[c].end = time(e); return ft.clips[c]; }
        }
        return null;
    }
    function overlaps(cl, s, e) { return cl.start.seconds < e - EPS && cl.end.seconds > s + EPS; }
    function trackFree(seq, idx, s, e) {
        var cl = seq.videoTracks[idx].clips;
        for (var y = 0; y < cl.numItems; y++) if (overlaps(cl[y], s, e)) return false;
        return true;
    }
    // A video track at index idx that is empty between s and e: the one already there, or a new one inserted at idx
    // (tracks above move up one, so titles and captions stay on top).
    function openTrackAt(seq, idx, s, e) {
        if (idx < seq.videoTracks.numTracks && trackFree(seq, idx, s, e)) return true;
        try {
            var n0 = seq.videoTracks.numTracks;
            app.enableQE();
            qe.project.getActiveSequence().addTracks(1, Math.min(idx, n0), 0, 0, 0, 0, 0);
            return seq.videoTracks.numTracks > n0 && trackFree(seq, idx, s, e);
        } catch (e1) {}
        return false;
    }
    function addBlur(seq, trackIdx, clip) {
        try {
            app.enableQE();
            var qt = qe.project.getActiveSequence().getVideoTrackAt(trackIdx), fx = qe.project.getVideoEffectByName("Gaussian Blur");
            if (!fx) return false;
            for (var k = 0; k < qt.numItems; k++) {
                var it = qt.getItemAt(k);
                if (it.type === "Clip" && Math.abs(it.start.secs - clip.start.seconds) < EPS) { it.addVideoEffect(fx); break; }
            }
            for (var a = 0; a < clip.components.numItems; a++) {
                var cp = clip.components[a];
                if (cp.matchName !== "AE.Impact_Blur_FX" && !/gaussian blur/i.test(String(cp.displayName))) continue;
                var amt = prop(cp, "Amount") || prop(cp, "Blurriness");
                if (amt) amt.setValue(CFG.blurAmount, true);
                // without this the blur fades to see-through at the picture's edges and the cameras show through
                var edge = prop(cp, "Edge Behavior"), rep = prop(cp, "Repeat Edge Pixels");
                if (edge) edge.setValue(CFG.blurEdge, true); else if (rep) rep.setValue(true, true);
                return true;
            }
        } catch (e) {}
        return false;
    }
    // Full-screen image: a sharp copy fitted to the frame over a blurred copy that fills it, both placed above
    // everything else on screen (below titles/captions). The original clip is switched off, not deleted.
    // o: { track, s, e, name }. seq must be the sequence open in the timeline. Returns true when both copies are in.
    function blurBehind(seq, o, review) {
        var orig = null, cl = seq.videoTracks[o.track].clips, i, t, where = tc(o.s) + "  " + o.name + ": ";
        for (i = 0; i < cl.numItems; i++) if (Math.abs(cl[i].start.seconds - o.s) < EPS) orig = cl[i];
        if (!orig || !orig.projectItem) return false;
        var item = orig.projectItem, size = pixelSize(item);
        if (seqFor(item) || !CFG.stillExt.test(o.name)) { review.push(where + "not a still image, so no blurred background was made (images only for now)."); return false; }
        if (!size) { review.push(where + "could not read its size, so no blurred background was made."); return false; }
        var top = o.track;
        for (t = o.track + 1; t < seq.videoTracks.numTracks; t++) {
            var tcl = seq.videoTracks[t].clips;
            for (i = 0; i < tcl.numItems; i++) if (overlaps(tcl[i], o.s, o.e) && !isGraphic(tcl[i])) { top = t; break; }
        }
        if (!openTrackAt(seq, top + 1, o.s, o.e) || !openTrackAt(seq, top + 2, o.s, o.e)) { review.push(where + "no room for the blurred background; add two empty video tracks above it and try again."); return false; }
        var W = seq.frameSizeHorizontal, H = seq.frameSizeVertical;
        var back = placeStill(seq, item, top + 1, o.s, o.e), front = placeStill(seq, item, top + 2, o.s, o.e);
        if (!back || !front) { review.push(where + "could not place the copies for the blurred background."); return false; }
        setScale(back, Math.max(W / size[0], H / size[1]) * 100);
        setScale(front, Math.min(W / size[0], H / size[1]) * 100);
        orig.disabled = true;
        if (!addBlur(seq, top + 1, back)) review.push(where + "the background copy is in place on V" + (top + 2) + " but Premiere would not add Gaussian Blur; drop it on by hand.");
        return true;
    }
    function hasBlur(clip) {
        try { for (var a = 0; a < clip.components.numItems; a++) if (clip.components[a].matchName === "AE.Impact_Blur_FX" || /gaussian blur/i.test(String(clip.components[a].displayName))) return true; } catch (e) {}
        return false;
    }
    // Undo of blurBehind for the image at o: removes the blurred copy and the sharp copy above it and switches the
    // original back on. Returns false when the image has no blurred copy (so it is not full screen yet).
    function unblur(seq, o) {
        var set = [], t, i, blurAt = -1;
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            var cl = seq.videoTracks[t].clips;
            for (i = 0; i < cl.numItems; i++) {
                if (Math.abs(cl[i].start.seconds - o.s) < EPS && Math.abs(cl[i].end.seconds - o.e) < EPS && cl[i].projectItem && cl[i].projectItem.nodeId === o.nodeId) {
                    set.push(cl[i]);
                    if (blurAt < 0 && hasBlur(cl[i])) blurAt = set.length - 1;
                }
            }
        }
        if (blurAt < 0) return false;
        if (blurAt > 0) set[blurAt - 1].disabled = false;
        if (blurAt + 1 < set.length) set[blurAt + 1].remove(false, false);
        set[blurAt].remove(false, false);
        return true;
    }
    // The vertical layer someone already built inside a wide nest (a 1080x1920 sequence on one of its tracks).
    function verticalLayerIn(wide) {
        for (var t = wide.videoTracks.numTracks - 1; t >= 0; t--) {
            for (var c = 0; c < wide.videoTracks[t].clips.numItems; c++) {
                var cl = wide.videoTracks[t].clips[c], inner = seqFor(cl.projectItem);
                if (inner && inner.frameSizeVertical > inner.frameSizeHorizontal) return { seq: inner, offset: cl.inPoint.seconds - cl.start.seconds };
            }
        }
        return null;
    }
    // A nest whose name says it is a group shot: "2-up", "3-UP", "2-BOX", "3 box", "2box"...
    // A multicam clip normally counts as one camera (its angle cannot be read), but one named like this is the wide shot.
    function wideByName(name) { return /(^|[^a-z0-9])[23][\s\-_]?(up|box)([^a-z0-9]|$)/i.test(String(name || "")); }
    // A wide shot by its name, whatever is inside: the above, or "WS", "Wide", "Wide shot" (a real wide camera).
    function wideShotName(name) { return wideByName(name) || /(^|[^a-z0-9])(ws|wide)([^a-z0-9]|$)/i.test(String(name || "")); }
    // One camera on its own: a horizontal nest with a single track in use that is not named as a wide shot.
    function isSolo(s) { return !!s && s.frameSizeHorizontal >= s.frameSizeVertical && populatedTracks(s) === 1 && !wideShotName(s.name); }
    // Is this timeline clip a multicam clip (it shows one angle of its nest, not all the tracks)? seq must be the open sequence.
    function multicamOn(seq, trackIdx, clip) {
        try {
            app.enableQE();
            var qt = qe.project.getActiveSequence().getVideoTrackAt(trackIdx);
            for (var k = 0; k < qt.numItems; k++) {
                var it = qt.getItemAt(k);
                if (it.type !== "Empty" && Math.abs(it.start.secs - clip.start.seconds) < EPS) return it.multicamEnabled === true;
            }
        } catch (e) {}
        return false;
    }
    // What a clip shows of the frame it sits in: its box in pixels (after Motion crops, clipped to the frame),
    // and u = where the middle of that box falls across the clip's own picture (0.5 = its centre).
    // A Transform effect on a clip (some split-screen nests place each person with one instead of with Motion).
    // It works inside the clip's own frame, before Motion: { comp, x, y (where the middle of the picture goes, 0-1
    // of that frame), s (scale, 1 = none) }, or null.
    function transformOf(clip) {
        try {
            for (var i = 0; i < clip.components.numItems; i++) {
                var c = clip.components[i];
                if (c.matchName !== "AE.ADBE Geometry") continue;
                var pos = prop(c, "Position").getValue(), an = [0.5, 0.5], sh = prop(c, "Scale Height"), k = sh ? Number(sh.getValue()) / 100 : 1;
                try { an = prop(c, "Anchor Point").getValue(); } catch (e0) {}
                return { comp: c, x: Number(pos[0]) + (0.5 - Number(an[0])) * k, y: Number(pos[1]) + (0.5 - Number(an[1])) * k, s: k };
            }
        } catch (e) {}
        return null;
    }
    // Puts a Transform effect back to doing nothing, so that Motion alone places the clip.
    function clearTransform(clip) {
        var tf = transformOf(clip);
        if (!tf) return;
        try {
            var a = prop(tf.comp, "Anchor Point"), p = prop(tf.comp, "Position"), h = prop(tf.comp, "Scale Height"), w = prop(tf.comp, "Scale Width");
            if (a) a.setValue([0.5, 0.5], true);
            if (p) p.setValue([0.5, 0.5], true);
            if (h) h.setValue(100, true);
            if (w) w.setValue(100, true);
        } catch (e) {}
    }
    function visRect(cl, W, H) {
        var sz = pixelSize(cl.projectItem) || [1920, 1080], m = motion(cl), k = getScale(cl) / 100, pos = [0.5, 0.5];
        try { pos = prop(m, "Position").getValue(); } catch (e) {}
        function crop(n) { var q = prop(m, n), v = 0; try { v = q ? Number(q.getValue()) : 0; } catch (e1) {} return v / 100; }
        var tf = transformOf(cl) || { x: 0.5, y: 0.5, s: 1 };
        var w = sz[0] * k, h = sz[1] * k, left = pos[0] * W - w / 2, top = pos[1] * H - h / 2;
        // the picture inside the clip's frame (moved and shrunk by a Transform effect, cut off at the frame's edges), then Motion's crops
        var fx0 = Math.max(0, tf.x - tf.s / 2, crop("Crop Left")), fx1 = Math.min(1, tf.x + tf.s / 2, 1 - crop("Crop Right"));
        var fy0 = Math.max(0, tf.y - tf.s / 2, crop("Crop Top")), fy1 = Math.min(1, tf.y + tf.s / 2, 1 - crop("Crop Bottom"));
        var x0 = Math.max(0, left + fx0 * w), x1 = Math.min(W, left + fx1 * w), y0 = Math.max(0, top + fy0 * h), y1 = Math.min(H, top + fy1 * h);
        var cx = left + tf.x * w, cy = top + tf.y * h;          // where the middle of the picture lands in the sequence
        return { x: cx / W, y: cy / H, k: k * tf.s, x0: x0, x1: x1, y0: y0, y1: y1, area: Math.max(0, x1 - x0) * Math.max(0, y1 - y0), u: w > 0 ? 0.5 + ((x0 + x1) / 2 - cx) / (w * tf.s) : 0.5 };
    }
    // How much of each camera can be seen once the cameras on the tracks above are laid over it (cams[i].seen, in
    // pixels). Split-screen nests are often built in layers: the bottom camera is the whole frame, and each one above
    // is cropped to cover the part to its right.
    function seenAreas(cams) {
        for (var i = 0; i < cams.length; i++) {
            var a = { x0: cams[i].x0, x1: cams[i].x1, y0: cams[i].y0, y1: cams[i].y1 };
            for (var j = 0; j < cams.length; j++) {
                var b = cams[j];
                if (b.track <= cams[i].track || a.x1 <= a.x0 || a.y1 <= a.y0) continue;
                var ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
                if (ox <= 0 || oy <= 0) continue;
                if (oy >= (a.y1 - a.y0) * 0.6) {                                  // covered across its height: lose a side
                    if (b.x0 <= a.x0 && b.x1 >= a.x1) a.x1 = a.x0;
                    else if (b.x0 > a.x0 && b.x1 >= a.x1) a.x1 = b.x0;
                    else if (b.x1 < a.x1 && b.x0 <= a.x0) a.x0 = b.x1;
                } else if (ox >= (a.x1 - a.x0) * 0.6) {                           // covered across its width: lose top or bottom
                    if (b.y0 > a.y0 && b.y1 >= a.y1) a.y1 = b.y0;
                    else if (b.y1 < a.y1 && b.y0 <= a.y0) a.y0 = b.y1;
                }
            }
            cams[i].seen = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
        }
    }
    // Sorts what is inside a wide nest: the people (one per camera track), the media (if the nest has media in it,
    // as in a "react" frame: people small, media big), and everything else (frames, dividers, switched-off clips).
    // W, H: the frame the layout was made for (a vertical copy of a 16x9 nest is still measured as 16x9).
    function nestParts(seq, W, H) {
        W = W || seq.frameSizeHorizontal; H = H || seq.frameSizeVertical;
        var cams = [], stills = [], junk = [], end = 0, t, c, i;
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            var tr = seq.videoTracks[t], first = null;
            for (c = 0; c < tr.clips.numItems; c++) {
                var cl = tr.clips[c];
                if (cl.disabled) { junk.push(cl); continue; }
                if (!isCameraClip(cl)) {
                    if (!isGraphic(cl) && CFG.stillExt.test(String(cl.name)) && !/frame|background|logo|divider|watermark|overlay/i.test(String(cl.name))) stills.push({ track: t, clip: cl });
                    else junk.push(cl);
                    continue;
                }
                if (!first) first = cl;
                end = Math.max(end, cl.end.seconds);
            }
            if (first) { var v = visRect(first, W, H); cams.push({ track: t, x: v.x, y: v.y, area: v.area, u: v.u, x0: v.x0, x1: v.x1, y0: v.y0, y1: v.y1, name: String(first.name), item: first.projectItem }); }
        }
        // A wide nest lying full-frame under the others, on screen only while they are not (a "media PiP" nest: the
        // plain wide shot until media comes up, then the people small beside the media). It is not one of the people
        // in the layout: in the vertical copy it becomes the vertical version of that wide.
        var under = null, j;
        for (i = 0; cams.length > 2 && i < cams.length && !under; i++) {
            var inner = seqFor(cams[i].item);
            if (!inner || isSolo(inner) || inner.frameSizeVertical > inner.frameSizeHorizontal || cams[i].area < W * H * 0.8 || isMediaName(cams[i].name)) continue;
            var mine = seq.videoTracks[cams[i].track].clips, clash = false;
            for (j = 0; j < cams.length && !clash; j++) {
                if (j === i) continue;
                var theirs = seq.videoTracks[cams[j].track].clips;
                for (var a = 0; a < mine.numItems && !clash; a++) for (var b = 0; b < theirs.numItems; b++) if (!theirs[b].disabled && !mine[a].disabled && overlaps(theirs[b], mine[a].start.seconds, mine[a].end.seconds)) { clash = true; break; }
            }
            if (!clash) under = cams[i];
        }
        if (under) { var rest = []; for (i = 0; i < cams.length; i++) if (cams[i] !== under) rest.push(cams[i]); cams = rest; }
        var media = null;
        for (i = 0; i < cams.length && !media; i++) if (isMediaName(cams[i].name)) media = cams[i];
        if (!media && cams.length > 2) {
            // no telling name: media is the picture that is clearly bigger than every camera
            // (measured by what can be seen of it, so the bottom layer of a layered split screen is not taken for media)
            seenAreas(cams);
            var bySize = cams.slice(0).sort(function (p, q) { return q.seen - p.seen; });
            if (bySize[0].seen > bySize[1].seen * 1.4) media = bySize[0];
        }
        if (media) { var ppl = []; for (i = 0; i < cams.length; i++) if (cams[i] !== media) ppl.push(cams[i]); cams = ppl; }
        // media that covers the whole frame is laid over the people, not shown beside them: it has no window in the layout
        if (media && media.area >= W * H * 0.8) media.full = true;
        // an image that covers part of the frame (not a full-frame overlay) is media too
        for (i = 0; i < stills.length; i++) {
            var sv = visRect(stills[i].clip, W, H), part = sv.area / (W * H);
            if (!media && cams.length && part > 0.04 && part < 0.8) { media = { track: stills[i].track, still: true, name: String(stills[i].clip.name) }; end = Math.max(end, stills[i].clip.end.seconds); }
            else junk.push(stills[i].clip);
        }
        return { cams: cams, media: media, junk: junk, end: end, under: under };
    }
    function isMediaName(n) { return /media|screen ?share/i.test(String(n)); }
    function shortName(n) { return String(n).replace(/\.[A-Za-z0-9]+$/, "").replace(/[-_ ]+[0-9a-f]{6,}[-_0-9a-zA-Z ]*$/, ""); }

    // Builds "<wide> VERT": a 1080x1920 copy of the wide nest with its cameras stacked inside the show's frame.
    // order: "auto" (every camera; left to right in the 16x9 becomes top to bottom) or track numbers top to bottom,
    // e.g. "3,1,2". Only the cameras named are stacked, so "3,1" on a three-camera wide makes a two-person 2-up.
    // A nest with media in it becomes: 3 people + media -> PIP (one on top, media, two side by side below);
    // 2 people + media -> 3-UP with the media in the middle; 1 person + media -> 2-up.
    function buildVerticalNest(wide, showBin, review, order) {
        var nestName = wide.name + " VERT", nn = 2;
        while (seqNamed(nestName)) nestName = wide.name + " VERT " + (nn++);
        var nest = newSequenceFromClone(wide, nestName);
        if (!nest) return null;
        var wideW = wide.frameSizeHorizontal, wideH = wide.frameSizeVertical;
        // Measure the layout on the 16x9 original (Premiere shifts Position values when the copy's frame size changes),
        // then pair each clip of the copy with its original: same track, same place in the track.
        var parts = nestParts(wide), cams = parts.cams, media = parts.media, junk = [], keep = {}, t, c, j, end = parts.end;
        for (t = 0; t < nest.videoTracks.numTracks; t++) {
            var role = media && media.track === t ? "media" : "";
            for (j = 0; j < cams.length; j++) if (cams[j].track === t) role = "cam";
            if (parts.under && parts.under.track === t) role = "under";
            var nc = nest.videoTracks[t].clips, oc = t < wide.videoTracks.numTracks ? wide.videoTracks[t].clips : null;
            for (c = 0; c < nc.numItems; c++) {
                var orig = oc && c < oc.numItems ? oc[c] : null, ok = false;
                if (role && orig && !orig.disabled) ok = (role === "media" && media.still) ? CFG.stillExt.test(String(orig.name)) : isCameraClip(orig);
                if (!ok) { junk.push(nc[c]); continue; }
                if (!keep[t]) keep[t] = [];
                keep[t].push({ clip: nc[c], at: nc[c].start.seconds, end: nc[c].end.seconds, inSec: orig.inPoint.seconds, v: visRect(orig, wideW, wideH) });
            }
        }
        if (media && media.full) {
            if (cams.length > 1) review.push("\"" + wide.name + "\" has full-screen media on V" + (media.track + 1) + "; \"" + nest.name + "\" shows the " + cams.length + " people without it.");
            for (c = 0; keep[media.track] && c < keep[media.track].length; c++) junk.push(keep[media.track][c].clip);
            media = null;
        }
        for (c = junk.length - 1; c >= 0; c--) { try { junk[c].remove(false, false); } catch (e1) {} }
        // clip handles can go stale once others on the track are removed: find each kept clip again by its start time
        for (var kt in keep) {
            var live = nest.videoTracks[parseInt(kt, 10)].clips;
            for (c = 0; c < keep[kt].length; c++) for (j = 0; j < live.numItems; j++) if (Math.abs(live[j].start.seconds - keep[kt][c].at) < EPS) keep[kt][c].clip = live[j];
        }
        for (t = 0; t < nest.audioTracks.numTracks; t++) {
            var at = nest.audioTracks[t];
            for (c = at.clips.numItems - 1; c >= 0; c--) at.clips[c].remove(false, false);
        }
        if (!parts.under && (cams.length === 0 || (cams.length < 2 && !media))) {
            if (cams.length === 0) {
                // nothing usable inside: don't put an empty nest on the timeline, keep the centre-cropped wide instead
                review.push("\"" + wide.name + "\" has no camera clips inside it, so no vertical wide was built; the wide shots stay a centre crop.");
                try { app.project.deleteSequence(nest); } catch (eDel) {}
                return null;
            }
            review.push("\"" + wide.name + "\" has 1 camera track; a stacked vertical needs 2 or 3, so \"" + nest.name + "\" was left unarranged.");
            return { seq: nest, offset: 0 };
        }
        var want = /^\d+(,\d+)*$/.test(String(order)) ? String(order).split(",") : null;
        if (want) {
            var picked = [], w;
            for (w = 0; w < want.length; w++) {
                for (j = 0; j < cams.length; j++) if (cams[j].track === parseInt(want[w], 10) - 1 && !cams[j].used) { cams[j].used = true; picked.push(cams[j]); }
            }
            if (picked.length < (media ? 1 : 2)) want = null;   // the order names tracks this wide does not have: stack everyone
        }
        var nCols = cams.length;                  // people side by side in the 16x9 wide
        // the framing maths below needs each camera's column in the 16x9 wide, which is its left-to-right rank
        var byX = cams.slice(0).sort(function (a, b) { return a.x - b.x; });
        for (j = 0; j < byX.length; j++) byX[j].col = j;
        if (want) {
            // cameras left out of the order are not in this vertical wide at all
            for (j = 0; j < cams.length; j++) if (!cams[j].used) {
                var dk = keep[cams[j].track] || [];
                for (c = 0; c < dk.length; c++) { try { dk[c].clip.remove(false, false); } catch (eRm) {} }
            }
            cams = picked;
        } else {
            // left to right in 16x9 becomes top to bottom; people already one above the other keep that order
            var stackedAlready = byX.length > 1 && byX[byX.length - 1].x - byX[0].x < 0.08;
            cams.sort(function (a, b) { return stackedAlready ? a.y - b.y : a.x - b.x; });
        }
        if (cams.length > 3) { review.push("\"" + wide.name + "\" has " + cams.length + " camera tracks; only the first three were stacked."); cams.length = 3; }
        // rows: 3 people, or 2 or 3 people around the media -> 3-row frame; 2 people, or 1 person over the media -> 2-up frame
        // pip: 3 people and media. One person in the top window, the media in the middle, two people side by side below.
        var n = cams.length, pip = !!media && n === 3, three = media ? n >= 2 : n !== 2, rowH = three ? CFG.rowH3 : CFG.rowH2, top = 0;
        var rows = media ? (three ? [CFG.rows3[0], CFG.rows3[2], CFG.rows3[2]] : [CFG.rows2[0]]) : (three ? CFG.rows3 : CFG.rows2);
        for (var k = 0; k < n; k++) {
            var trk = keep[cams[k].track] || [];
            top = Math.max(top, cams[k].track);
            for (c = 0; c < trk.length; c++) {
                var cl2 = trk[c].clip, sz = pixelSize(cl2.projectItem) || [1920, 1080];
                var px = trk[c].v.x, old16 = trk[c].v.k;
                clearTransform(cl2);          // the person is placed with Motion from here on
                var sc = Math.max(rowH / sz[1], three ? CFG.stackScale3 / 100 * 1080 / sz[1] : 0);
                // where this person sits in the camera's own frame (0.5 = centre): in a nest with media each camera is a
                // small window, so it is the middle of what shows; in a plain wide it is the middle of the person's column
                var u = media ? trk[c].v.u : 0.5 + ((cams[k].col + 0.5) / nCols * wideW - px * wideW) / (sz[0] * old16);
                var slack = Math.max(0, (sz[0] * sc - CFG.width) / 2 / CFG.width);
                var nx = 0.5 - (u - 0.5) * sz[0] * sc / CFG.width;
                nx = Math.max(0.5 - slack, Math.min(0.5 + slack, nx));
                var cropTB = Math.max(0, (sz[1] * sc - rowH) / 2 / (sz[1] * sc) * 100);
                if (pip && k > 0) {
                    // half-width window: the picture just as tall as the row, the person in the middle of the window,
                    // and whatever spills over the divider cropped off
                    sc = rowH / sz[1];
                    var picW = sz[0] * sc, halfW = picW / 2, x0 = k === 1 ? 0 : CFG.pipEdge[1], x1 = k === 1 ? CFG.pipEdge[0] : CFG.width;
                    var pcx = clamp((x0 + x1) / 2 - (u - 0.5) * picW, x1 - halfW, x0 + halfW);
                    setScale(cl2, sc * 100);
                    setPos(cl2, [pcx / CFG.width, rows[k]]);
                    setCrop(cl2, k === 2 ? Math.max(0, (x0 - (pcx - halfW)) / picW * 100) : 0, 0, k === 1 ? Math.max(0, (pcx + halfW - x1) / picW * 100) : 0, 0);
                    continue;
                }
                setScale(cl2, sc * 100);
                setPos(cl2, [nx, rows[k]]);
                setCrop(cl2, 0, cropTB, 0, cropTB);
            }
        }
        if (media) {
            var mtr = keep[media.track] || [], shortfall = false;
            top = Math.max(top, media.track);
            for (c = 0; c < mtr.length; c++) {
                var mc = mtr[c].clip, ms = pixelSize(mc.projectItem);
                clearTransform(mc);
                if (!ms) { review.push("\"" + nest.name + "\": could not read the size of " + mc.name + ", check its scale."); ms = [1920, 1080]; }
                var ratio = ms[0] / ms[1], msc;
                if (three && ratio > 1.6 && ratio < 1.95) {
                    // close to the shape of the middle window: fill it, trimming the few pixels that spill over
                    msc = Math.max(CFG.width / ms[0], CFG.rowH3 / ms[1]);
                    var mcrop = Math.max(0, (ms[1] * msc - CFG.rowH3) / 2 / (ms[1] * msc) * 100);
                    setCrop(mc, 0, mcrop, 0, mcrop);
                } else {
                    msc = three ? Math.min(CFG.midMediaMaxW / ms[0], CFG.midMediaMaxH / ms[1]) : Math.min(CFG.mediaMaxW / ms[0], CFG.mediaMaxH / ms[1]);
                    setCrop(mc, 0, 0, 0, 0);
                    shortfall = true;
                }
                setScale(mc, msc * 100);
                setPos(mc, three ? [0.5, CFG.rows3[1]] : CFG.mediaPos);
                // labelled so the editor can see which clip is the media, and so face centring leaves it alone
                if (!isMediaName(mc.name)) { try { mc.name = "MEDIA " + mc.name; } catch (eN) {} }
            }
            if (shortfall) review.push("\"" + nest.name + "\": the media does not fill its window, so there is nothing behind its edges. Add a background plate under it if needed.");
        }
        // the wide underneath: each stretch of it becomes the same stretch of that wide's own vertical version
        if (parts.under) {
            // (one already built in this run is used again; otherwise an existing one, unless a fresh build was asked for)
            var run = $.bulwark._run || ($.bulwark._run = { built: {}, fresh: false });
            var inner = seqFor(parts.under.item), iv = run.built[inner.sequenceID] || (run.fresh ? null : seqNamed(inner.name + " VERT")), uk = keep[parts.under.track] || [], utr = nest.videoTracks[parts.under.track];
            if (iv && iv.frameSizeVertical <= iv.frameSizeHorizontal) iv = null;
            if (!iv) { var built = buildVerticalNest(inner, showBin, review, "auto"); iv = built ? built.seq : null; if (iv) run.built[inner.sequenceID] = iv; }
            top = Math.max(top, parts.under.track);
            for (c = 0; c < uk.length; c++) {
                for (j = utr.clips.numItems - 1; j >= 0; j--) if (Math.abs(utr.clips[j].start.seconds - uk[c].at) < EPS) { try { utr.clips[j].remove(false, false); } catch (eU) {} }
                if (!iv) continue;
                iv.projectItem.setInPoint(uk[c].inSec, 4);
                iv.projectItem.setOutPoint(uk[c].inSec + (uk[c].end - uk[c].at), 4);
                var putU = overwriteVideo(nest, parts.under.track, iv.projectItem, uk[c].at, uk[c].end);
                if (putU && Math.abs(putU.end.seconds - uk[c].end) > EPS) putU.end = time(uk[c].end);
                if (!putU) review.push("\"" + nest.name + "\": could not place \"" + iv.name + "\" at " + tc(uk[c].at) + "; add it by hand.");
            }
            if (iv) { try { iv.projectItem.clearInPoint(4); iv.projectItem.clearOutPoint(4); } catch (eC) {} }
            else review.push("\"" + nest.name + "\": could not build a vertical version of \"" + inner.name + "\", so those stretches are empty.");
        }
        // the frame goes over the stretches where the people are on screen (all of the nest, unless a wide lies under them)
        var spans = [];
        for (k = 0; k < cams.length; k++) { var sk = keep[cams[k].track] || []; for (c = 0; c < sk.length; c++) spans.push({ s: sk[c].at, e: sk[c].end }); }
        spans.sort(function (p1, p2) { return p1.s - p2.s; });
        var merged = [];
        for (k = 0; k < spans.length; k++) {
            if (merged.length && spans[k].s <= merged[merged.length - 1].e + EPS) merged[merged.length - 1].e = Math.max(merged[merged.length - 1].e, spans[k].e);
            else merged.push({ s: spans[k].s, e: spans[k].e });
        }
        var frame = n ? frameIn(showBin, pip ? "pip" : (three ? "3up" : "2up")) : null;
        if (n && !frame) review.push("\"" + showBin.name + "\" has no " + (pip ? "3-person PIP" : (three ? "3-UP" : "2-up")) + " frame, so \"" + nest.name + "\" has no frame on it.");
        for (k = 0; frame && k < merged.length; k++) {
            var ft = firstFreeTrack(nest, top + 1, merged[k].s, merged[k].e);
            if (ft < 0 || !placeStill(nest, frame, ft, merged[k].s, merged[k].e)) { review.push("Could not place " + frame.name + " in \"" + nest.name + "\" at " + tc(merged[k].s) + "; add it on the top track."); break; }
        }
        $.bulwark.matchRate(nest);
        return { seq: nest, offset: 0, made: true, media: !!media };
    }

    // Shows = the sub-bins of "9x16 Frames" that hold at least one frame.
    $.bulwark.listShows = function () {
        try {
            if (!app.project) return "ERR|No project is open.";
            var found = locateFrames();
            if (!found || !found.shows.length) return "ERR|" + noFrames();
            var out = [];
            for (var i = 0; i < found.shows.length; i++) out.push(found.shows[i].name);
            return "OK|" + out.join("|");
        } catch (err) { return "ERR|" + String(err); }
    };

    // Camera tracks of the wide nest used by the open sequence, each with the name of the single-camera nest
    // built on the same footage ("JVL", "Tim", ...). Returns "OK|<wide names>|<track no>:<name>|...".
    // solo: list the solo cameras on the open sequence's own tracks instead (for a 3-up built from them):
    // "OK|<wide shot names>|<timeline track no>:<name>|...".
    $.bulwark.listCameras = function (solo) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            if (solo === true || solo === "true") {
                var so = [], wn = [], got = {}, st, sc;
                for (st = 0; st < seq.videoTracks.numTracks; st++) {
                    var scl = seq.videoTracks[st].clips, soloName = null;
                    for (sc = 0; sc < scl.numItems; sc++) {
                        var sq = seqFor(scl[sc].projectItem);
                        if (!sq || sq.frameSizeVertical > sq.frameSizeHorizontal) continue;
                        if (isSolo(sq)) { if (!soloName) soloName = sq.name; }
                        else if (!got[sq.sequenceID]) { got[sq.sequenceID] = true; wn.push(sq.name.replace(/[|]/g, " ")); }
                    }
                    if (soloName) so.push((st + 1) + ":" + soloName.replace(/[|:]/g, " "));
                }
                if (so.length < 2) return "ERR|\"" + seq.name + "\" has " + so.length + " solo camera nest" + (so.length === 1 ? "" : "s") + " on its tracks; a 3-up built from solo shots needs 2 or 3.";
                return "OK|" + wn.join(", ") + "|" + so.join("|");
            }
            var wides = [], singles = [], seen = {}, t, c, i;
            function sortNest(ns, isMulticam) {
                if (!ns || seen[ns.sequenceID]) return;
                seen[ns.sequenceID] = true;
                if (ns.frameSizeVertical > ns.frameSizeHorizontal) return;
                if (populatedTracks(ns) < 2) { singles.push(ns); return; }
                if (!isMulticam || wideByName(ns.name)) { wides.push(ns); return; }
                // a multicam clip shows one of its tracks at a time: the wide shots are among the nests on those tracks
                for (var a = 0; a < ns.videoTracks.numTracks; a++) {
                    var cl = ns.videoTracks[a].clips;
                    for (var b = 0; b < cl.numItems; b++) sortNest(seqFor(cl[b].projectItem), false);
                }
            }
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                for (c = 0; c < seq.videoTracks[t].clips.numItems; c++) {
                    var tc0 = seq.videoTracks[t].clips[c], ns0 = seqFor(tc0.projectItem);
                    if (ns0 && !seen[ns0.sequenceID]) sortNest(ns0, populatedTracks(ns0) > 1 && multicamOn(seq, t, tc0));
                }
            }
            if (!wides.length) return "ERR|No wide-shot nest in \"" + seq.name + "\".";
            // the order is picked for the wide with the most people; the others follow it by track number
            var wide = null, parts = null, nMedia = 0, names = [];
            for (i = 0; i < wides.length; i++) {
                var pw = nestParts(wides[i]);
                if (pw.media && !pw.media.full) nMedia++;
                names.push(wides[i].name.replace(/[|]/g, " "));
                if (!parts || pw.cams.length > parts.cams.length) { parts = pw; wide = wides[i]; }
            }
            function nestNameFor(item) {
                for (var i = 0; i < singles.length; i++) {
                    for (var a = 0; a < singles[i].videoTracks.numTracks; a++) {
                        var cl = singles[i].videoTracks[a].clips;
                        for (var b = 0; b < cl.numItems; b++) if (cl[b].projectItem && cl[b].projectItem.nodeId === item.nodeId) return singles[i].name;
                    }
                }
                return null;
            }
            // people only: media inside the nest and switched-off clips are not part of the order
            var out = [];
            for (t = 0; t < parts.cams.length; t++) {
                var nm = nestNameFor(parts.cams[t].item) || shortName(parts.cams[t].name);
                out.push((parts.cams[t].track + 1) + ":" + nm.replace(/[|:]/g, " "));
            }
            // "media": every wide has media in a window. "somemedia": only some of them do.
            if (nMedia) out.push(nMedia === wides.length ? "0:media" : "0:somemedia");
            return "OK|" + names.join(", ") + "|" + out.join("|");
        } catch (err) { return "ERR|" + String(err); }
    };

    // Selected image clips in the open sequence go full screen over a blurred copy of themselves.
    $.bulwark.blurSelected = function () {
        var review = [];
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var sel = [], picked = [], t, c, i;
            try { sel = seq.getSelection(); } catch (e) {}
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    for (i = 0; i < sel.length; i++) {
                        if (sel[i].nodeId === cl[c].nodeId) { if (!isGraphic(cl[c]) && cl[c].projectItem) picked.push({ track: t, s: cl[c].start.seconds, e: cl[c].end.seconds, name: String(cl[c].name), nodeId: cl[c].projectItem.nodeId }); break; }
                    }
                }
            }
            if (!picked.length) return "ERR|Select the image clip (or clips) in the timeline first.";
            // toggle: an image that already has its blurred copy goes back to how it was
            var done = 0, undone = 0, seen = {}, msg = [];
            for (i = 0; i < picked.length; i++) {
                var key = picked[i].nodeId + "@" + Math.round(picked[i].s * 100);
                if (seen[key]) continue;
                seen[key] = true;
                if (unblur(seq, picked[i])) undone++;
                else if (blurBehind(seq, picked[i], review)) done++;
            }
            if (!done && !undone) return "ERR|" + (review.join("\n") || "Nothing was changed.");
            if (done) msg.push(done + " image" + (done === 1 ? "" : "s") + " now full screen over a blurred copy. Click again with it selected to put it back.");
            if (undone) msg.push(undone + " image" + (undone === 1 ? "" : "s") + " put back: blurred copy removed, original switched on.");
            return "OK|" + msg.join("\n") + "|" + review.join("\n");
        } catch (err) { return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : ""); }
    };

    // Stretches of the timeline covered by a background plate, touching plates merged. plates: [{s, e, track}].
    // A 16x9 layout frame: a graphic with windows cut in it ("Three Frame Media - 16:9.png") laid over small cameras
    // and a piece of media. It marks a media section the same way a background plate does. Not the 9x16 frames.
    function isFrame169(name) {
        name = String(name);
        return CFG.stillExt.test(name) && /frame/i.test(name) && !/^9x16|9\s*[x:.]\s*16|vert|pip/i.test(name);
    }
    // The highest track under a layout frame that holds a camera or wide nest during it (-1: none, so not a layout).
    // clips: [{ s, e, track, nest: true/false }]
    function camTopUnder(frame, clips) {
        var top = -1;
        for (var i = 0; i < clips.length; i++) {
            var o = clips[i];
            if (o.nest && o.track < frame.track && o.s < frame.e - EPS && o.e > frame.s + EPS && o.track > top) top = o.track;
        }
        return top;
    }
    function mergeSegs(plates) {
        var segs = [];
        for (var i = 0; i < plates.length; i++) {
            var merged = false;
            for (var k = 0; k < segs.length; k++) {
                if (plates[i].s <= segs[k].e + EPS && plates[i].e >= segs[k].s - EPS) {
                    segs[k].s = Math.min(segs[k].s, plates[i].s); segs[k].e = Math.max(segs[k].e, plates[i].e);
                    segs[k].bgTrack = Math.min(segs[k].bgTrack, plates[i].track); segs[k].frame = segs[k].frame || !!plates[i].frame; merged = true; break;
                }
            }
            if (!merged) segs.push({ s: plates[i].s, e: plates[i].e, bgTrack: plates[i].track, top: plates[i].track, frame: !!plates[i].frame });
        }
        return segs;
    }

    // Media sections of the open sequence, for the per-section layout picker.
    // Returns "OK|<start sec>~<end sec>~<media clip names>|..." in timeline order.
    $.bulwark.listMedia = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var plates = [], others = [], frames = [], t, c, i, k;
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    var nm = String(cl[c].name);
                    if (isGraphic(cl[c]) || CFG.removeNames.test(nm)) continue;
                    var o = { s: cl[c].start.seconds, e: cl[c].end.seconds, track: t, name: nm, nest: !!seqFor(cl[c].projectItem) };
                    if (CFG.backgroundNames.test(nm)) plates.push(o); else if (!o.nest && isFrame169(nm)) frames.push(o); else others.push(o);
                }
            }
            for (i = 0; i < frames.length; i++) {
                var ct = camTopUnder(frames[i], others);
                if (ct >= 0) plates.push({ s: frames[i].s, e: frames[i].e, track: ct, frame: true });
            }
            var segs = mergeSegs(plates), out = [];
            segs.sort(function (a, b) { return a.s - b.s; });
            for (k = 0; k < segs.length; k++) {
                var names = [], seen = {};
                for (i = 0; i < others.length; i++) {
                    var mid = (others[i].s + others[i].e) / 2;
                    if (others[i].track > segs[k].bgTrack && mid >= segs[k].s - EPS && mid <= segs[k].e + EPS && !seen[others[i].name]) { seen[others[i].name] = true; names.push(others[i].name.replace(/[|~]/g, " ")); }
                }
                out.push(segs[k].s.toFixed(2) + "~" + segs[k].e.toFixed(2) + "~" + names.join(", "));
            }
            return "OK|" + out.join("|");
        } catch (err) { return "ERR|" + String(err); }
    };

    // ---- Centre people on their faces -------------------------------------------------------------------
    // The panel does this in three steps, because face detection runs outside Premiere:
    //   1. faceFrames() exports a few frames of every camera nest used by the open vertical sequence
    //   2. the panel finds the faces in those frames (macOS Vision, lib/faces.js)
    //   3. centre(result) moves every clip sideways so that person's face sits in the middle of their window
    // One measurement per camera is used for all of its clips, so the framing does not jump between cuts.
    function hhmmss(sec) {
        var s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
        function p(n) { return (n < 10 ? "0" : "") + n; }
        return p(h) + ":" + p(m) + ":" + p(r) + ":00";
    }
    function seqById(id) {
        for (var i = 0; i < app.project.sequences.numSequences; i++) if (app.project.sequences[i].sequenceID === id) return app.project.sequences[i];
        return null;
    }
    // "single": a 16x9 nest of one camera. "nest": a stacked vertical wide this panel built ("<wide> VERT").
    function faceKind(s) {
        if (!s) return null;
        if (s.frameSizeHorizontal > s.frameSizeVertical) return populatedTracks(s) === 1 ? "single" : null;
        return (/ VERT( \d+)?$/.test(s.name) && populatedTracks(s) > 1) ? "nest" : null;
    }
    function clamp(v, lo, hi) { return lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)); }
    function median(a) { a.sort(function (p, q) { return p - q; }); return a[Math.floor(a.length / 2)]; }

    $.bulwark.faceFrames = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            if (seq.frameSizeVertical <= seq.frameSizeHorizontal) return "ERR|Open the vertical (9x16) sequence first.";
            var srcs = {}, order = [], t, c, i, k;
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    var s = seqFor(cl[c].projectItem), kind = faceKind(s);
                    if (!kind) continue;
                    if (!srcs[s.sequenceID]) { srcs[s.sequenceID] = { kind: kind, times: [] }; order.push(s.sequenceID); }
                    srcs[s.sequenceID].times.push(cl[c].inPoint.seconds + (cl[c].end.seconds - cl[c].start.seconds) / 2);
                }
            }
            if (!order.length) return "ERR|No camera nests in this sequence to centre.";
            app.enableQE();
            var dir = Folder.temp.fsName, jobs = {}, paths = [], stamp = new Date().getTime();
            for (i = 0; i < order.length; i++) {
                var src = srcs[order[i]], times = src.times.sort(function (a, b) { return a - b; }), n = Math.min(CFG.faceSamples, times.length);
                app.project.openSequence(order[i]);
                var q = qe.project.getActiveSequence();
                for (k = 0; k < n; k++) {
                    var at = times[n === 1 ? 0 : Math.round(k * (times.length - 1) / (n - 1))];
                    var base = dir + "/bulwark_face_" + stamp + "_" + paths.length + ".png";
                    q.exportFramePNG(hhmmss(at), base);
                    var real = new File(base + ".png").exists ? base + ".png" : base;   // Premiere adds its own .png
                    if (!new File(real).exists) continue;
                    jobs[real] = { id: order[i], kind: src.kind };
                    paths.push(real);
                }
            }
            app.project.openSequence(seq.sequenceID);
            $.bulwark._faceJobs = { seqID: seq.sequenceID, jobs: jobs };
            if (!paths.length) return "ERR|Premiere would not export frames to look for faces.";
            return "OK|" + paths.join("|");
        } catch (err) { return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : ""); }
    };

    // Moves one camera clip sideways so the face (u = its x in the camera picture, 0..1) is centred in the clip's window,
    // never so far that the picture stops covering the window. Returns "moved", "crop" (side crop from the 16x9 edit,
    // left alone) or "".
    function centreClip(clip, u, srcW, W) {
        var m = motion(clip), pp = prop(m, "Position"), sp = prop(m, "Scale");
        if (!pp || !sp) return "";
        try { if (pp.isTimeVarying()) return ""; } catch (e) {}
        var pos = pp.getValue(), picW = srcW * Number(sp.getValue()) / 100, half = picW / 2, pcx;
        var pl = prop(m, "Crop Left"), pr = prop(m, "Crop Right"), cL = pl ? Number(pl.getValue()) : 0, cR = pr ? Number(pr.getValue()) : 0;
        var L = CFG.pipEdge[0], R = CFG.pipEdge[1], bottomRow = Math.abs(pos[1] - CFG.rows3[2]) < 0.02;
        if (cL > 0.5 || cR > 0.5) {
            if (!bottomRow || (cL > 0.5 && cR > 0.5)) return "crop";
            if (cR > 0.5) {            // PIP bottom-left window: x 0..L
                pcx = clamp(L / 2 - (u - 0.5) * picW, L - half, half);
                pr.setValue(Math.max(0, (pcx + half - L) / picW * 100), true);
            } else {                   // PIP bottom-right window: x R..W
                pcx = clamp((R + W) / 2 - (u - 0.5) * picW, W - half, R + half);
                pl.setValue(Math.max(0, (R - (pcx - half)) / picW * 100), true);
            }
        } else {
            if (picW < W) return "";
            pcx = clamp(W / 2 - (u - 0.5) * picW, W - half, half);
        }
        pp.setValue([pcx / W, pos[1]], true);
        return "moved";
    }
    // A stacked vertical wide: each face found in a window moves that window's camera so the face is centred.
    // A window is a full-width row, or one half of the bottom row of a PIP nest (told by the camera's side crop).
    function centreNest(nest, frames) {
        var W = nest.frameSizeHorizontal, wins = [], t, c, i, k, moved = 0;
        function num(q) { var v = 0; try { v = q ? Number(q.getValue()) : 0; } catch (e) {} return v; }
        for (t = 0; t < nest.videoTracks.numTracks; t++) {
            var cl = nest.videoTracks[t].clips;
            for (c = 0; c < cl.numItems; c++) {
                if (!isCameraClip(cl[c]) || isMediaName(cl[c].name)) continue;   // media in a window is not a person
                var m = motion(cl[c]), pp = prop(m, "Position"), y = 0.5, x0 = 0, x1 = W, hit = null;
                try { y = pp.getValue()[1]; } catch (e) {}
                var cL = num(prop(m, "Crop Left")), cR = num(prop(m, "Crop Right"));
                if (Math.abs(y - CFG.rows3[2]) < 0.02 && cR > 0.5 && cL <= 0.5) x1 = CFG.pipEdge[0];
                else if (Math.abs(y - CFG.rows3[2]) < 0.02 && cL > 0.5 && cR <= 0.5) x0 = CFG.pipEdge[1];
                for (i = 0; i < wins.length; i++) if (Math.abs(wins[i].y - y) < 0.03 && wins[i].x0 === x0 && wins[i].x1 === x1) hit = wins[i];
                if (!hit) { hit = { y: y, x0: x0, x1: x1, clips: [], xs: [] }; wins.push(hit); }
                hit.clips.push(cl[c]);
            }
        }
        for (i = 0; i < frames.length; i++) {
            for (k = 0; k < frames[i].length; k++) {
                var f = frames[i][k], best = null;
                for (t = 0; t < wins.length; t++) {
                    if (Math.abs(wins[t].y - f.y) >= 0.13 || f.x * W < wins[t].x0 || f.x * W > wins[t].x1) continue;
                    if (!best || Math.abs(wins[t].y - f.y) < Math.abs(best.y - f.y)) best = wins[t];
                }
                if (best) best.xs.push(f.x);
            }
        }
        for (i = 0; i < wins.length; i++) {
            var w = wins[i];
            if (!w.xs.length) continue;
            var shift = ((w.x0 + w.x1) / 2 / W - median(w.xs)) * W;
            for (c = 0; c < w.clips.length; c++) {
                var clip = w.clips[c], m2 = motion(clip), p2 = prop(m2, "Position"), sz = pixelSize(clip.projectItem);
                if (!p2) continue;
                var pos = p2.getValue(), pcx = pos[0] * W + shift;
                if (sz) {
                    var picW = sz[0] * getScale(clip) / 100, half = picW / 2;
                    pcx = clamp(pcx, w.x1 - half, w.x0 + half);
                    // a half-width window: crop again to the divider now that the picture has moved
                    if (w.x1 < W) { var qr = prop(m2, "Crop Right"); if (qr) qr.setValue(Math.max(0, (pcx + half - w.x1) / picW * 100), true); }
                    if (w.x0 > 0) { var ql = prop(m2, "Crop Left"); if (ql) ql.setValue(Math.max(0, (w.x0 - (pcx - half)) / picW * 100), true); }
                }
                p2.setValue([pcx / W, pos[1]], true);
            }
            moved++;
        }
        return moved;
    }
    // found: the output of lib/faces.js, one line per frame: "<path>|cx,cy,w,h;cx,cy,w,h" (fractions of the picture).
    $.bulwark.centre = function (found) {
        var review = [], notes = [];
        try {
            var seq = app.project.activeSequence, job = $.bulwark._faceJobs, path;
            if (job && job.jobs) for (path in job.jobs) { try { new File(path).remove(); } catch (e0) {} }
            if (!seq || !job || job.seqID !== seq.sequenceID) return "ERR|The open sequence changed; run it again with the vertical sequence open.";
            var lines = String(found).split("\n"), per = {}, i, k, id;
            for (i = 0; i < lines.length; i++) {
                var bar = lines[i].indexOf("|"), jb = bar > 0 ? job.jobs[lines[i].slice(0, bar)] : null;
                if (!jb) continue;
                var faces = [], parts = lines[i].slice(bar + 1).split(";");
                for (k = 0; k < parts.length; k++) {
                    var f = parts[k].split(",");
                    if (f.length === 4 && !isNaN(parseFloat(f[0]))) faces.push({ x: parseFloat(f[0]), y: parseFloat(f[1]), w: parseFloat(f[2]) });
                }
                if (!per[jb.id]) per[jb.id] = { kind: jb.kind, frames: [] };
                per[jb.id].frames.push(faces);
            }
            $.bulwark._faceJobs = null;
            var U = {}, names = [], nMoved = 0, nCrop = 0, nNoFace = 0, W = seq.frameSizeHorizontal, t, c;
            for (id in per) {
                var s = seqById(id);
                if (!s) continue;
                if (per[id].kind === "nest") {
                    var rowsMoved = centreNest(s, per[id].frames);
                    if (rowsMoved) notes.push("\"" + s.name + "\": " + rowsMoved + (rowsMoved === 1 ? " person" : " people") + " centred in their windows.");
                    else review.push("No faces found in \"" + s.name + "\"; it was left as it was.");
                    continue;
                }
                var xs = [];
                for (i = 0; i < per[id].frames.length; i++) {
                    var big = null;
                    for (k = 0; k < per[id].frames[i].length; k++) if (!big || per[id].frames[i][k].w > big.w) big = per[id].frames[i][k];
                    if (big) xs.push(big.x);
                }
                if (xs.length) { U[id] = median(xs); names.push(s.name); }
                else { nNoFace++; review.push("No face found in \"" + s.name + "\"; its clips were left as they were."); }
            }
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    var cs = seqFor(cl[c].projectItem);
                    if (!cs || U[cs.sequenceID] === undefined) continue;
                    var res = centreClip(cl[c], U[cs.sequenceID], cs.frameSizeHorizontal, W);
                    if (res === "moved") nMoved++; else if (res === "crop") nCrop++;
                }
            }
            if (nMoved) notes.unshift(nMoved + " camera clips centred on the face (" + names.join(", ") + ").");
            if (nCrop) review.push(nCrop + " camera clips have a side crop from the 16x9 edit and were not moved.");
            if (!notes.length) return "ERR|" + (review.join("\n") || "No faces were found, so nothing was moved.");
            return "OK|" + notes.join("\n") + "|" + review.join("\n");
        } catch (err) { return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : ""); }
    };

    // ---- Which camera does each multicam clip show? ----------------------------------------------------
    // Premiere does not say which angle a multicam clip is on, so it is read off the picture: angleFrames() exports
    // one frame of the timeline per multicam clip, plus the same moment of every nest on the multicam's tracks; the
    // panel finds the angle whose frame is the same picture and hands reformat() the answer.
    var TICKS = 254016000000;
    // Timecode text for a moment in a sequence, to the frame, in the format that sequence displays.
    function tcAt(s, sec) {
        var fd = Number(s.timebase) / TICKS, N = Math.round(1 / fd), fmt = 0, zero = 0;
        try { fmt = s.getSettings().videoDisplayFormat; } catch (e) {}
        try { zero = Number(s.zeroPoint) / TICKS; } catch (e1) {}
        var f = Math.round((sec + zero) / fd), drop = fmt === 102 || fmt === 106, sep = drop ? ";" : ":";
        if (drop) { var D = N === 60 ? 4 : 2, per10 = N * 600 - 9 * D, tens = Math.floor(f / per10), r = f % per10; f += 9 * D * tens + (r > D ? D * Math.floor((r - D) / (N * 60 - D)) : 0); }
        function p(n) { return (n < 10 ? "0" : "") + n; }
        var ff = f % N, ts = Math.floor(f / N);
        return p(Math.floor(ts / 3600)) + sep + p(Math.floor(ts % 3600 / 60)) + sep + p(ts % 60) + sep + p(ff);
    }
    // The clip on one track of a nest that is playing at a moment (seconds in the nest), or null.
    function clipAt(tr, sec) {
        for (var c = 0; c < tr.clips.numItems; c++) if (tr.clips[c].start.seconds <= sec + EPS && tr.clips[c].end.seconds > sec + EPS) return tr.clips[c];
        return null;
    }
    // Returns "OK|<clip start>~<timeline frame>~<track no>><angle frame>~...|..." for the multicam clips of the open
    // sequence ("OK|" when it has none). Only angles that are nests can be exported; a multicam of raw files is skipped.
    $.bulwark.angleFrames = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            app.enableQE();
            var clips = [], jobs = {}, order = [], files = [], t, c, i, k;
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var tr = seq.videoTracks[t];
                for (c = 0; c < tr.clips.numItems; c++) {
                    var cl = tr.clips[c], ns = cl.disabled ? null : seqFor(cl.projectItem);
                    if (!ns || populatedTracks(ns) < 2 || wideByName(ns.name) || !multicamOn(seq, t, cl)) continue;
                    var mid = (cl.start.seconds + cl.end.seconds) / 2, src = cl.inPoint.seconds + (mid - cl.start.seconds), o = { s: cl.start.seconds, mid: mid, cands: [] };
                    for (k = 0; k < ns.videoTracks.numTracks; k++) {
                        var ac = clipAt(ns.videoTracks[k], src), as = ac && !ac.disabled ? seqFor(ac.projectItem) : null;
                        if (!as) continue;
                        if (!jobs[as.sequenceID]) { jobs[as.sequenceID] = []; order.push(as.sequenceID); }
                        var cand = { track: k + 1, path: "" };
                        o.cands.push(cand);
                        jobs[as.sequenceID].push({ at: ac.inPoint.seconds + (src - ac.start.seconds), cand: cand });
                    }
                    if (o.cands.length) clips.push(o);
                }
            }
            if (!clips.length) return "OK|";
            var dir = Folder.temp.fsName, stamp = new Date().getTime(), n = 0;
            function shot(q, s, sec) {
                var base = dir + "/bulwark_angle_" + stamp + "_" + (n++);
                q.exportFramePNG(tcAt(s, sec), base);
                var real = new File(base + ".png").exists ? base + ".png" : base;   // Premiere adds its own .png
                if (!new File(real).exists) return "";
                files.push(real);
                return real;
            }
            var q0 = qe.project.getActiveSequence();
            for (i = 0; i < clips.length; i++) clips[i].tl = shot(q0, seq, clips[i].mid);
            for (i = 0; i < order.length; i++) {
                var as2 = seqById(order[i]);
                app.project.openSequence(order[i]);
                var q = qe.project.getActiveSequence();
                for (k = 0; k < jobs[order[i]].length; k++) jobs[order[i]][k].cand.path = shot(q, as2, jobs[order[i]][k].at);
                try { q.close(); } catch (eC) {}     // do not leave a tab open for every camera
            }
            app.project.openSequence(seq.sequenceID);
            $.bulwark._angleFiles = files;
            var out = [];
            for (i = 0; i < clips.length; i++) {
                if (!clips[i].tl) continue;
                var row = [clips[i].s.toFixed(3), clips[i].tl];
                for (k = 0; k < clips[i].cands.length; k++) if (clips[i].cands[k].path) row.push(clips[i].cands[k].track + ">" + clips[i].cands[k].path);
                if (row.length > 2) out.push(row.join("~"));
            }
            return "OK|" + out.join("|");
        } catch (err) { return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : ""); }
    };

    // ---- Wide shots as a stack of the solo cameras ------------------------------------------------------
    // For a show whose wide shot is one real camera there is no nest to stack, so the wide shot is built from the
    // solo cameras lying under it on the timeline: they are switched on and put in the rows of the 3-UP (or 2-up)
    // frame, the wide clip is switched off (kept), and the frame goes on the first free track above.
    // wides: [{ clip, s, e, track, name }]. order: timeline track numbers top to bottom ("1,3,2"), or "auto".
    function stackSolos(seq, showBin, order, wides, review) {
        var out = { n: 0, names: [] }, sTracks = [], sWant = /^\d+(,\d+)*$/.test(String(order)) ? String(order).split(",") : null, sk, t, c, i;
        if (sWant) { for (sk = 0; sk < sWant.length; sk++) if (parseInt(sWant[sk], 10) <= seq.videoTracks.numTracks) sTracks.push(parseInt(sWant[sk], 10) - 1); }
        else {
            for (t = 0; t < seq.videoTracks.numTracks && sTracks.length < 3; t++) {
                var stc = seq.videoTracks[t].clips;
                for (c = 0; c < stc.numItems; c++) if (isSolo(seqFor(stc[c].projectItem))) { sTracks.push(t); break; }
            }
        }
        if (sTracks.length > 3) sTracks.length = 3;
        if (sTracks.length < 2) { review.push("Wide shots were left as they were: a stack of solo shots needs 2 or 3 solo camera nests on the timeline's tracks."); return out; }
        var s3 = sTracks.length === 3, sRows = s3 ? CFG.rows3 : CFG.rows2, sRowH = s3 ? CFG.rowH3 : CFG.rowH2, runs = [];
        app.enableQE();
        var qSeq = qe.project.getActiveSequence();
        // the solo clip on a track that plays right through s..e, cut to exactly that stretch if it is longer
        function soloClip(tk, s, e) {
            function find(exact) {
                var cl = seq.videoTracks[tk].clips;
                for (var z = 0; z < cl.numItems; z++) {
                    if (exact ? (Math.abs(cl[z].start.seconds - s) < EPS && Math.abs(cl[z].end.seconds - e) < EPS) : (cl[z].start.seconds <= s + EPS && cl[z].end.seconds >= e - EPS)) return cl[z];
                }
                return null;
            }
            var hit = find(false);
            if (!hit || !isSolo(seqFor(hit.projectItem))) return null;
            try {
                if (hit.end.seconds > e + EPS) qSeq.getVideoTrackAt(tk).razor(tcAt(seq, e));
                if (hit.start.seconds < s - EPS) qSeq.getVideoTrackAt(tk).razor(tcAt(seq, s));
            } catch (eRz) {}
            return find(true);
        }
        wides.sort(function (a, b) { return a.s - b.s; });
        for (i = 0; i < wides.length; i++) {
            var w = wides[i], got = [];
            for (sk = 0; sk < sTracks.length; sk++) { var sc = soloClip(sTracks[sk], w.s, w.e); if (sc) got.push(sc); }
            if (got.length < sTracks.length) { review.push(tc(w.s) + "  " + w.name + ": not every solo camera has a clip under this wide shot, so it was left as the wide shot."); continue; }
            for (sk = 0; sk < got.length; sk++) {
                var sz = pixelSize(got[sk].projectItem) || [1920, 1080];
                var k = Math.max(sRowH / sz[1], s3 ? CFG.stackScale3 / 100 * 1080 / sz[1] : 0), cr = Math.max(0, (sz[1] * k - sRowH) / 2 / (sz[1] * k) * 100);
                // keep the person where face centring put them: read it off one of this camera's full-height clips
                var nx = 0.5, fullK = seq.frameSizeVertical / sz[1], mates = seq.videoTracks[sTracks[sk]].clips, W = seq.frameSizeHorizontal;
                for (c = 0; c < mates.numItems; c++) {
                    if (!mates[c].projectItem || mates[c].projectItem.nodeId !== got[sk].projectItem.nodeId || Math.abs(getScale(mates[c]) - fullK * 100) > 0.5) continue;
                    var mp = getPos(mates[c]);
                    if (mp) { var half = sz[0] * k / 2; nx = clamp(W / 2 + (mp[0] * W - W / 2) * k / fullK, W - half, half) / W; break; }
                }
                got[sk].disabled = false;
                setScale(got[sk], k * 100);
                setPos(got[sk], [nx, sRows[sk]]);
                setCrop(got[sk], 0, cr, 0, cr);
                if (!out.n) out.names.push(String(got[sk].name));
            }
            w.clip.disabled = true;
            out.n++;
            if (w.had) continue;       // already a stack (only its order changed): its frame is in place
            var topT = w.track, run = runs.length ? runs[runs.length - 1] : null;
            for (sk = 0; sk < sTracks.length; sk++) topT = Math.max(topT, sTracks[sk]);
            if (run && Math.abs(run.e - w.s) < EPS) { run.e = w.e; run.top = Math.max(run.top, topT); }
            else runs.push({ s: w.s, e: w.e, top: topT });
        }
        var sFrame = frameIn(showBin, s3 ? "3up" : "2up");
        if (runs.length && !sFrame) review.push("\"" + showBin.name + "\" has no " + (s3 ? "3-UP" : "2-up") + " frame, so the stacked wide shots have no frame on them.");
        for (i = 0; sFrame && i < runs.length; i++) {
            var sft = firstFreeTrack(seq, runs[i].top + 1, runs[i].s, runs[i].e);
            if (sft < 0) { try { var sn0 = seq.videoTracks.numTracks; qSeq.addTracks(1, sn0, 0, 0, 0, 0, 0); if (seq.videoTracks.numTracks > sn0) sft = sn0; } catch (eTr) {} }
            if (sft < 0 || !placeStill(seq, sFrame, sft, runs[i].s, runs[i].e)) review.push(tc(runs[i].s) + "  Could not place " + sFrame.name + " over the stacked wide shot; add it on the top track.");
        }
        return out;
    }
    // ---- A sequence that is already vertical (AutoPod social clips) is laid out where it is -----------------
    // AutoPod cuts its social clips straight into a 1080x1920 sequence: one track per solo camera, switched on and
    // off cut by cut, two or three on together for a group shot. Each stretch is laid out by how many are on:
    // one fills the frame; two or three are stacked in the 2-up / 3-UP rows and get the frame if there is none yet.
    // Stretches with media over the cameras (an image, a video, a background plate) are left as the editor made them.
    function layVertical(seq, showBin, order, notes, review) {
        var W = seq.frameSizeHorizontal, H = seq.frameSizeVertical, t, c, i, k, tracks = [], cuts = [], above = [];
        var want = /^\d+(,\d+)*$/.test(String(order)) ? String(order).split(",") : null;
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            var cl = seq.videoTracks[t].clips, solo = false;
            for (c = 0; c < cl.numItems; c++) {
                var it = cl[c].projectItem, ns = seqFor(it);
                if (isSolo(ns)) { solo = true; cuts.push(cl[c].start.seconds); cuts.push(cl[c].end.seconds); }
                else if (!isGraphic(cl[c]) && !cl[c].disabled) above.push({ s: cl[c].start.seconds, e: cl[c].end.seconds, track: t, frame: !ns && isAFrame(it), wide: !!ns });
            }
            if (solo) tracks.push(t);
        }
        if (!tracks.length) return "ERR|\"" + seq.name + "\" is already vertical and has no solo camera nests on its tracks, so there is nothing to lay out. Open the 16x9 version instead.";
        if (want) {
            var ordered = [];
            for (i = 0; i < want.length; i++) for (k = 0; k < tracks.length; k++) if (tracks[k] === parseInt(want[i], 10) - 1) ordered.push(tracks[k]);
            for (k = 0; k < tracks.length; k++) { var inIt = false; for (i = 0; i < ordered.length; i++) if (ordered[i] === tracks[k]) inIt = true; if (!inIt) ordered.push(tracks[k]); }
            tracks = ordered;
        }
        cuts.sort(function (a, b) { return a - b; });
        app.enableQE();
        var qSeq = qe.project.getActiveSequence(), nOne = 0, nStack = 0, nMedia = 0, nKept = 0, runs = [], wides = 0;
        function near(a, b, tol) { return Math.abs(a - b) <= tol; }
        // the solo clip of a track playing over a..b, cut down to exactly a..b when it runs on into another stretch
        function piece(tk, a, b) {
            function find(exact) {
                var cl = seq.videoTracks[tk].clips;
                for (var z = 0; z < cl.numItems; z++) {
                    if (exact ? (Math.abs(cl[z].start.seconds - a) < EPS && Math.abs(cl[z].end.seconds - b) < EPS) : (cl[z].start.seconds <= a + EPS && cl[z].end.seconds >= b - EPS)) return cl[z];
                }
                return null;
            }
            var hit = find(false);
            if (!hit || hit.disabled || !isSolo(seqFor(hit.projectItem))) return null;
            try {
                if (hit.end.seconds > b + EPS) qSeq.getVideoTrackAt(tk).razor(tcAt(seq, b));
                if (hit.start.seconds < a - EPS) qSeq.getVideoTrackAt(tk).razor(tcAt(seq, a));
            } catch (eRz) {}
            return find(true);
        }
        for (i = 0; i + 1 < cuts.length; i++) {
            var a = cuts[i], b = cuts[i + 1], mid = (a + b) / 2, on = [], media = false, framed = false, wideOn = false, top = 0;
            if (b - a < EPS) continue;
            for (k = 0; k < above.length; k++) {
                if (above[k].s > mid || above[k].e < mid) continue;
                if (above[k].frame) framed = true; else if (above[k].wide) wideOn = true; else media = true;
            }
            if (media) { nMedia++; continue; }
            if (wideOn) { wides++; continue; }
            for (k = 0; k < tracks.length; k++) {
                var live = false, tcl = seq.videoTracks[tracks[k]].clips;
                for (c = 0; c < tcl.numItems; c++) if (tcl[c].start.seconds <= mid && tcl[c].end.seconds >= mid && !tcl[c].disabled && isSolo(seqFor(tcl[c].projectItem))) live = true;
                if (live) on.push(tracks[k]);
            }
            if (!on.length) continue;
            if (on.length > 3) on.length = 3;
            var n = on.length, rows = n === 1 ? [0.5] : (n === 2 ? CFG.rows2 : CFG.rows3), rowH = n === 1 ? H : (n === 2 ? CFG.rowH2 : CFG.rowH3), changed = false;
            for (k = 0; k < n; k++) {
                var pc = piece(on[k], a, b);
                if (!pc) continue;
                var sz = pixelSize(pc.projectItem) || [1920, 1080];
                var sc = n === 1 ? H / sz[1] : Math.max(rowH / sz[1], n === 3 ? CFG.stackScale3 / 100 * 1080 / sz[1] : 0);
                var cr = n === 1 ? 0 : Math.max(0, (sz[1] * sc - rowH) / 2 / (sz[1] * sc) * 100), pos = getPos(pc) || [0.5, 0.5];
                top = Math.max(top, on[k]);
                // already where it belongs (and maybe centred on the face since): leave it exactly as it is
                if (near(getScale(pc), sc * 100, 0.5) && near(pos[1], rows[k], 0.005)) continue;
                setScale(pc, sc * 100); setPos(pc, [0.5, rows[k]]); setCrop(pc, 0, cr, 0, cr);
                changed = true;
            }
            if (changed) { if (n === 1) nOne++; else nStack++; } else nKept++;
            if (n > 1 && !framed) {
                var run = runs.length ? runs[runs.length - 1] : null;
                if (run && run.n === n && Math.abs(run.e - a) < EPS) { run.e = b; run.top = Math.max(run.top, top); }
                else runs.push({ s: a, e: b, top: top, n: n });
            }
        }
        var nFr = 0, missing = {};
        for (i = 0; i < runs.length; i++) {
            var kind = runs[i].n === 3 ? "3up" : "2up", fr = frameIn(showBin, kind);
            if (!fr) { missing[kind] = true; continue; }
            var ft = firstFreeTrack(seq, runs[i].top + 1, runs[i].s, runs[i].e);
            if (ft < 0) { try { var n0 = seq.videoTracks.numTracks; qSeq.addTracks(1, n0, 0, 0, 0, 0, 0); if (seq.videoTracks.numTracks > n0) ft = n0; } catch (eT) {} }
            if (ft >= 0 && placeStill(seq, fr, ft, runs[i].s, runs[i].e)) nFr++;
            else review.push(tc(runs[i].s) + "  Could not place " + fr.name + "; add it on the top track.");
        }
        for (var mk in missing) review.push("No " + (mk === "3up" ? "3-UP" : "2-up") + " frame was found, so the stacked shots have no frame. Pick the frame file by name under Options and run it again.");
        notes.push("Laid out \"" + seq.name + "\" where it is (it is already vertical).");
        notes.push(nOne + " single shot" + (nOne === 1 ? "" : "s") + " set to fill the frame, " + nStack + " group shot" + (nStack === 1 ? "" : "s") + " stacked" + (nFr ? ", " + nFr + " frame" + (nFr === 1 ? "" : "s") + " added" : "") + (nKept ? "; " + nKept + " already in place and left alone" : "") + ".");
        if (nMedia) notes.push(nMedia + " stretch" + (nMedia === 1 ? "" : "es") + " with media over the cameras left as they were.");
        if (wides) review.push(wides + " stretch" + (wides === 1 ? " has" : "es have") + " a wide-shot nest on screen; use \"Wide shots: stack solo cameras\" under After a recut for those.");
        return "OK|" + notes.join("\n") + "|" + review.join("\n");
    }

    // A wide-shot clip in a vertical sequence: a wide nest (by name, or with several tracks in use), or the stacked
    // vertical nest the panel built from one ("<wide> VERT").
    function isWideClip(cl) {
        var s = seqFor(cl.projectItem);
        if (!s) return false;
        if (s.frameSizeVertical > s.frameSizeHorizontal) return / VERT( \d+)?$/.test(s.name) && populatedTracks(s) > 1;
        return populatedTracks(s) > 1 || wideShotName(s.name);
    }
    // The solo clips stacked under a switched-off wide clip (2 in the 2-up rows or 3 in the 3-UP rows), or null.
    function stackUnder(seq, wide) {
        var found = [], t, c;
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            var cl = seq.videoTracks[t].clips;
            for (c = 0; c < cl.numItems; c++) {
                if (cl[c].disabled || cl[c].start.seconds > wide.start.seconds + EPS || cl[c].end.seconds < wide.end.seconds - EPS) continue;
                var ns = seqFor(cl[c].projectItem), m = motion(cl[c]), pl = prop(m, "Crop Left"), pr = prop(m, "Crop Right"), side = 0;
                if (!isSolo(ns)) continue;
                try { side = Math.max(pl ? Number(pl.getValue()) : 0, pr ? Number(pr.getValue()) : 0); } catch (e) {}
                var pos = getPos(cl[c]);
                if (pos && side < 0.5) found.push({ clip: cl[c], y: pos[1], track: t });
            }
        }
        var rows = found.length === 3 ? CFG.rows3 : (found.length === 2 ? CFG.rows2 : null);
        if (!rows) return null;
        found.sort(function (a, b) { return a.y - b.y; });
        for (c = 0; c < rows.length; c++) if (Math.abs(found[c].y - rows[c]) > 0.06) return null;
        return found;
    }
    // Switches every wide shot of the open vertical sequence between the two looks.
    // on true: each wide shot on screen becomes a stack of the solo cameras. on false: each stack goes back to the
    // wide shot (solo clips back to full height and switched off, frame removed, wide clip switched on).
    $.bulwark.soloWides = function (showBinName, order, on) {
        var review = [];
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            if (seq.frameSizeVertical <= seq.frameSizeHorizontal) return "ERR|Open the vertical (9x16) sequence first.";
            var t, c, i, k, wides = [];
            on = on === true || on === "true";
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    if (!isWideClip(cl[c])) continue;
                    // stacking also takes the wide shots that are stacks already, so a new order can be applied to them
                    var had = on && cl[c].disabled && !!stackUnder(seq, cl[c]);
                    if (cl[c].disabled !== on || had) wides.push({ clip: cl[c], s: cl[c].start.seconds, e: cl[c].end.seconds, track: t, name: String(cl[c].name), had: had });
                }
            }
            if (on) {
                if (!wides.length) return "ERR|No wide shot is on screen in \"" + seq.name + "\", so there is nothing to stack.";
                var found = locateFrames();
                if (!found || !found.shows.length) return "ERR|" + noFrames();
                var showBin = showBinNamed(found, showBinName);
                if (!showBin) return "ERR|Pick the show on the Reframe tab first, so the right frame is used.";
                var res = stackSolos(seq, showBin, order, wides, review);
                if (!res.n) return "ERR|" + (review.join("\n") || "Nothing was changed.");
                return "OK|" + res.n + " wide shot" + (res.n === 1 ? "" : "s") + " now a stack of the solo cameras (" + res.names.join(", ") + ", top to bottom). Centre people again if the framing needs it.|" + review.join("\n");
            }
            // back to the wide shot
            var n = 0, done = [], H = seq.frameSizeVertical;
            for (i = 0; i < wides.length; i++) {
                var st = stackUnder(seq, wides[i].clip);
                if (!st) continue;
                for (k = 0; k < st.length; k++) {
                    var sz = pixelSize(st[k].clip.projectItem) || [1920, 1080], x = 0.5, others = seq.videoTracks[st[k].track].clips, full = H / sz[1] * 100;
                    // sit where this camera sits in its full-height shots (it may have been centred on the face)
                    for (c = 0; c < others.numItems; c++) {
                        if (others[c].projectItem && others[c].projectItem.nodeId === st[k].clip.projectItem.nodeId && Math.abs(getScale(others[c]) - full) < 0.5) { var op = getPos(others[c]); if (op) { x = op[0]; break; } }
                    }
                    setScale(st[k].clip, full); setPos(st[k].clip, [x, 0.5]); setCrop(st[k].clip, 0, 0, 0, 0);
                    st[k].clip.disabled = true;
                }
                wides[i].clip.disabled = false;
                done.push(wides[i]);
                n++;
            }
            if (!n) return "ERR|No stacked wide shot was found in \"" + seq.name + "\".";
            // the frames that sat over those stacks: a frame still is trimmed off or removed wherever a stack was undone
            var nFr = 0;
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var fl = seq.videoTracks[t].clips;
                for (c = fl.numItems - 1; c >= 0; c--) {
                    var f = fl[c];
                    if (!f.projectItem || seqFor(f.projectItem) || !isAFrame(f.projectItem)) continue;
                    var cover = 0;
                    for (i = 0; i < done.length; i++) cover += Math.max(0, Math.min(f.end.seconds, done[i].e) - Math.max(f.start.seconds, done[i].s));
                    if (cover > (f.end.seconds - f.start.seconds) - 0.05) { try { f.remove(false, false); nFr++; } catch (eR) {} }
                    else if (cover > 0.05) review.push(tc(f.start.seconds) + "  " + f.name + " also covers shots that are not wide shots, so it was left in place; trim it by hand.");
                }
            }
            return "OK|" + n + " stacked wide shot" + (n === 1 ? "" : "s") + " put back to the wide camera" + (nFr ? "; " + nFr + " frame" + (nFr === 1 ? "" : "s") + " removed" : "") + ".|" + review.join("\n");
        } catch (err) { return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : ""); }
    };

    // perSection: layouts for single media sections, "<section start sec>=<layout>;...", e.g. "15.35=pip;79.95=full".
    // angles: what each multicam clip shows, "<clip start sec>=<track no of its nest>;...", from the panel (see angleFrames).
    // solo: wide shots become a 3-up (or 2-up) of the solo cameras lying under them on the timeline, instead of a
    // vertical copy of the wide nest; order then names timeline tracks, top to bottom.
    // stackOrder: for a sequence that is already vertical, the solo cameras top to bottom (timeline track numbers).
    $.bulwark.reformat = function (showBinName, layout, order, rebuild, blur, perSection, angles, solo, stackOrder) {
        if (layout !== "mid3" && layout !== "pip" && layout !== "full") layout = "2up";
        function isStacked(l) { return l === "mid3" || l === "pip"; }
        function nameOf(l) { return l === "pip" ? "3-person PIP" : (l === "mid3" ? "3-UP with media in the middle" : (l === "full" ? "full screen over a blurred copy" : "2-up")); } // ExtendScript mis-parses chained ?: without brackets
        var notes = [], review = [];
        try {
            var af = $.bulwark._angleFiles || [];
            for (var fi = 0; fi < af.length; fi++) { try { new File(af[fi]).remove(); } catch (eF) {} }
            $.bulwark._angleFiles = null;
            var src = app.project.activeSequence;
            if (!src) return "ERR|Open the 16x9 sequence you want to convert first.";
            var srcW = src.frameSizeHorizontal, srcH = src.frameSizeVertical;
            var found = locateFrames();
            if (srcH >= srcW) return layVertical(src, found && found.shows.length ? (showBinNamed(found, showBinName) || found.shows[0]) : null, stackOrder || "auto", notes, review);
            if (!found || !found.shows.length) return "ERR|" + noFrames();
            var showBin = showBinNamed(found, showBinName);
            if (!showBin) return "ERR|Could not find the \"" + showBinName + "\" frames in \"" + found.bin.name + "\". Press Refresh names and pick the show again.";
            function frameFor(l) { return frameIn(showBin, l === "pip" ? "pip" : (l === "mid3" ? "3up" : "2up")); } // frame laid over a media section
            var cards169 = findBinLike(app.project.rootItem, CFG.endCards169Bin) || findBinWith(app.project.rootItem, ["16x9", "endcard"], "9x16");
            var cards916 = findBinLike(app.project.rootItem, CFG.endCards916Bin) || findBinWith(app.project.rootItem, ["9x16", "endcard"], "16x9");

            function match916(cardName) {
                var prefix = cardName.replace(/[-_ ]*(4K|16[x.:]*9).*$/i, "").toUpperCase();
                if (!cards916 || prefix.length < 3) return null;
                return firstItemStarting(cards916, prefix);
            }
            // The 9x16 end card for the show picked in the panel: "9x16 BULWARK TAKES" -> BULWARK-TAKES-9-16-..., letters only.
            function letters(s) { return String(s).toUpperCase().replace(/^9X16\s*/, "").replace(/[^A-Z]/g, ""); }
            function showCardFor(binName) {
                if (!cards916) return null;
                var key = CFG.showEndCards[binName] || letters(binName);
                if (key.length < 3) return null;
                function walk(bin) {
                    for (var z = 0; z < bin.children.numItems; z++) {
                        var ch = bin.children[z];
                        if (ch.type === ProjectItemType.BIN) { var h = walk(ch); if (h) return h; }
                        else if (letters(ch.name).indexOf(key) === 0) return ch;
                    }
                    return null;
                }
                return walk(cards916);
            }
            var showCard = showCardFor(showBinName);

            // 1. Copy the sequence and make the copy vertical.
            var before = {};
            for (var i = 0; i < app.project.sequences.numSequences; i++) before[app.project.sequences[i].sequenceID] = true;
            src.clone();
            var seq = null;
            for (i = 0; i < app.project.sequences.numSequences; i++) {
                if (!before[app.project.sequences[i].sequenceID]) { seq = app.project.sequences[i]; break; }
            }
            if (!seq) return "ERR|Premiere did not create a copy of the sequence.";
            seq.name = src.name + " VERT";
            // File the vertical copy in its own bin (made at the top of the project if it is not there yet; an
            // existing bin of that name is used wherever it is, whatever its capitals). The edit goes on either way.
            try {
                var vbin = (function find(parent) {
                    for (var b = 0; b < parent.children.numItems; b++) {
                        var c = parent.children[b];
                        if (c.type !== ProjectItemType.BIN) continue;
                        if (String(c.name).toLowerCase() === CFG.vertBin.toLowerCase()) return c;
                        var hit = find(c);
                        if (hit) return hit;
                    }
                    return null;
                })(app.project.rootItem) || app.project.rootItem.createBin(CFG.vertBin);
                if (vbin && seq.projectItem) seq.projectItem.moveBin(vbin);
            } catch (eBin) {}
            var st = seq.getSettings();
            st.videoFrameWidth = CFG.width;
            st.videoFrameHeight = CFG.height;
            seq.setSettings(st);
            if (seq.frameSizeHorizontal !== CFG.width || seq.frameSizeVertical !== CFG.height) {
                return "ERR|Made \"" + seq.name + "\" but Premiere refused to change its frame size to " + CFG.width + "x" + CFG.height + ". Nothing else was done.";
            }
            app.project.openSequence(seq.sequenceID);
            var fill = CFG.height / srcH; // 1.7778 for a 1080-high source: fills the vertical frame top to bottom
            var T = seq.videoTracks.numTracks, t, c;

            // 1b. A multicam clip whose angle is known is swapped for the nest on that angle (a camera, or a wide shot),
            // so the steps below lay it out like any other camera or wide clip.
            var nAngle = 0, angleOf = {}, angleItems = [], ap = String(angles || "").split(";");
            for (i = 0; i < ap.length; i++) { var kv = ap[i].split("="); if (kv.length === 2 && parseInt(kv[1], 10) > 0) angleOf[Math.round(parseFloat(kv[0]) * 100)] = parseInt(kv[1], 10); }
            for (t = 0; t < T && angles; t++) {
                var mtr = seq.videoTracks[t], swaps = [];
                for (c = 0; c < mtr.clips.numItems; c++) {
                    var mcl = mtr.clips[c], mns = seqFor(mcl.projectItem), trackNo = angleOf[Math.round(mcl.start.seconds * 100)];
                    if (!trackNo || !mns || trackNo > mns.videoTracks.numTracks || populatedTracks(mns) < 2 || mcl.disabled || !multicamOn(seq, t, mcl)) continue;
                    var acl = clipAt(mns.videoTracks[trackNo - 1], mcl.inPoint.seconds);
                    if (acl && acl.projectItem) swaps.push({ s: mcl.start.seconds, e: mcl.end.seconds, off: mcl.disabled, item: acl.projectItem, inSec: acl.inPoint.seconds + (mcl.inPoint.seconds - acl.start.seconds) });
                }
                for (i = 0; i < swaps.length; i++) {
                    var sw = swaps[i], old = null;
                    for (c = 0; c < mtr.clips.numItems; c++) if (Math.abs(mtr.clips[c].start.seconds - sw.s) < EPS) old = mtr.clips[c];
                    if (!old) continue;
                    old.remove(false, false);
                    sw.item.setInPoint(sw.inSec, 4);
                    sw.item.setOutPoint(sw.inSec + (sw.e - sw.s), 4);
                    var got = overwriteVideo(seq, t, sw.item, sw.s, sw.e);
                    angleItems.push(sw.item);
                    if (!got) { review.push(tc(sw.s) + "  Could not swap the multicam clip for " + sw.item.name + "; lay that shot out by hand."); continue; }
                    if (Math.abs(got.end.seconds - sw.e) > EPS) got.end = time(sw.e);
                    got.disabled = sw.off;
                    nAngle++;
                }
            }
            for (i = 0; i < angleItems.length; i++) { try { angleItems[i].clearInPoint(4); angleItems[i].clearOutPoint(4); } catch (eA) {} }

            // 2. Sort every clip into a role.
            var all = [];
            for (t = 0; t < T; t++) {
                var tr = seq.videoTracks[t];
                for (c = 0; c < tr.clips.numItems; c++) {
                    var clip = tr.clips[c], item = clip.projectItem, name = String(clip.name);
                    var o = { clip: clip, track: t, s: clip.start.seconds, e: clip.end.seconds, name: name, item: item, role: "camera" };
                    if (isGraphic(clip)) o.role = "graphic";
                    else if (CFG.removeNames.test(name)) o.role = "remove";
                    else if (isIn(cards169, item) || (/\.(mp4|mov)$/i.test(name) && /4K|16[x.:]*9/i.test(name) && match916(name))) o.role = "endcard";
                    else if (CFG.backgroundNames.test(name)) o.role = "background";
                    else if (!seqFor(item) && isFrame169(name)) o.role = "frame169";
                    else if (!seqFor(item) && CFG.stillExt.test(name)) o.role = "still";
                    o.nest = !!seqFor(item);
                    all.push(o);
                }
            }

            // 3. Media segments = stretches covered by a background plate. Everything above the plate is media.
            var plates = [];
            for (i = 0; i < all.length; i++) if (all[i].role === "background") plates.push(all[i]);
            // ...or by a 16x9 layout frame over small cameras: the cameras' top track stands in for the plate's track
            for (i = 0; i < all.length; i++) {
                if (all[i].role !== "frame169") continue;
                var camTop = camTopUnder(all[i], all);
                if (camTop < 0) { all[i].role = "still"; continue; }
                plates.push({ s: all[i].s, e: all[i].e, track: camTop, frame: true });
            }
            var segs = mergeSegs(plates), picks = String(perSection || "").split(";"), anyStacked = false, used = {};
            segs.sort(function (a, b) { return a.s - b.s; });
            for (var k = 0; k < segs.length; k++) {
                segs[k].layout = layout;
                var picked = false;
                for (var pk = 0; pk < picks.length; pk++) {
                    var pr = picks[pk].split("=");
                    if (pr.length === 2 && /^(2up|mid3|pip|full)$/.test(pr[1]) && Math.abs(parseFloat(pr[0]) - segs[k].s) < 0.05) { segs[k].layout = pr[1]; picked = true; }
                }
                if (segs[k].frame && !picked) {
                    // a layout frame already says how many people share the screen: count the cameras that are on in it
                    var mid0 = (segs[k].s + segs[k].e) / 2, onCams = 0;
                    for (i = 0; i < all.length; i++) {
                        var oc = all[i], ocs = oc.nest ? seqFor(oc.item) : null;
                        if (ocs && oc.track <= segs[k].bgTrack && !oc.clip.disabled && oc.s <= mid0 && oc.e >= mid0 && populatedTracks(ocs) === 1) onCams++;
                    }
                    segs[k].layout = onCams >= 3 ? "pip" : (onCams === 2 ? "mid3" : "2up");
                }
                if (isStacked(segs[k].layout)) anyStacked = true;
                used[segs[k].layout] = (used[segs[k].layout] || 0) + 1;
            }
            function segAt(o) {
                var mid = (o.s + o.e) / 2;
                for (var q = 0; q < segs.length; q++) if (mid >= segs[q].s - EPS && mid <= segs[q].e + EPS) return segs[q];
                return null;
            }

            // 4. Apply the layout.
            var nFull = 0, nMulticam = 0, nTop = 0, nMedia = 0, nRemoved = 0, nCards = 0, nGraphics = 0, nFrames169 = 0;
            var toRemove = [], cardsToSwap = [], wideClips = [], fullStills = [], wantBlur = !(blur === false || blur === "false");
            var soloOn = solo === true || solo === "true", soloWides = [];
            for (i = 0; i < all.length; i++) {
                var o2 = all[i], sg = segAt(o2);
                if (o2.role === "graphic") { nGraphics++; continue; }
                if (o2.role === "remove") { toRemove.push(o2); continue; }
                if (o2.role === "endcard") { cardsToSwap.push(o2); continue; }
                if (o2.role === "frame169") { toRemove.push(o2); nFrames169++; continue; }     // the 9x16 frame replaces it (step 8)
                if (o2.role === "background") {
                    var bl = sg ? sg.layout : layout;
                    if (bl === "full") setScale(o2.clip, getScale(o2.clip) * fill);
                    else if (isStacked(bl)) { setScale(o2.clip, getScale(o2.clip) * CFG.rowH3 / srcH); setPos(o2.clip, [0.5, CFG.rows3[1]]); }
                    else setPos(o2.clip, CFG.backgroundPos);
                    continue;
                }
                if (sg && o2.track > sg.bgTrack) {
                    // media in the bottom window (2-up) or the middle window (3-UP / PIP)
                    var stacked = isStacked(sg.layout), full = sg.layout === "full";
                    var size = pixelSize(o2.item), boxW = full ? CFG.width : (stacked ? CFG.midMediaMaxW : CFG.mediaMaxW), boxH = full ? CFG.height : (stacked ? CFG.midMediaMaxH : CFG.mediaMaxH);
                    if (size) setScale(o2.clip, Math.min(boxW / size[0], boxH / size[1]) * 100);
                    else { setScale(o2.clip, getScale(o2.clip) * CFG.mediaFallbackFactor); review.push(tc(o2.s) + "  " + o2.name + ": could not read its size, check the scale."); }
                    setPos(o2.clip, full ? [0.5, 0.5] : (stacked ? [0.5, CFG.rows3[1]] : CFG.mediaPos));
                    if (full) fullStills.push(o2);   // sharp copy over a blurred copy, placed in step 10
                    sg.top = Math.max(sg.top, o2.track);
                    nMedia++;
                    continue;
                }
                if (sg && sg.layout !== "full") {
                    // camera under the media: placed in step 5
                    o2.inSeg = sg;
                    o2.base = getScale(o2.clip);
                    if (sg.frame) {
                        // in the 16x9 frame this camera was shrunk into a small window: remember where (for the order),
                        // then put it back to full size so the vertical layout can place it
                        var p169 = getPos(o2.clip);
                        o2.y169 = p169 ? p169[1] : 0.5;
                        setScale(o2.clip, 100); setCrop(o2.clip, 0, 0, 0, 0); setPos(o2.clip, [0.5, 0.5]);
                        o2.base = 100;
                    }
                    if (o2.s < sg.s - 0.1 || o2.e > sg.e + 0.1) review.push(tc(o2.s) + "  " + o2.name + " (V" + (o2.track + 1) + ") runs past the media at " + tc(sg.s) + "-" + tc(sg.e) + "; trim it or the frame.");
                    nTop++;
                    continue;
                }
                if (o2.role === "still") {
                    var sz = pixelSize(o2.item);
                    if (sz) setScale(o2.clip, CFG.width / sz[0] * 100);
                    if (wantBlur) fullStills.push(o2);
                    else review.push(tc(o2.s) + "  " + o2.name + ": full-screen image with no background plate. Fitted to width; nothing behind it.");
                    continue;
                }
                setScale(o2.clip, getScale(o2.clip) * fill);
                var wseq = seqFor(o2.item);
                if (soloOn && wseq && !o2.clip.disabled && (populatedTracks(wseq) > 1 ? (wideByName(wseq.name) || !multicamOn(seq, o2.track, o2.clip)) : wideShotName(wseq.name))) { soloWides.push(o2); continue; }
                if (wseq && populatedTracks(wseq) > 1 && !wideByName(wseq.name) && multicamOn(seq, o2.track, o2.clip)) { nFull++; nMulticam++; }
                else if (wseq && populatedTracks(wseq) > 1) wideClips.push(o2); else nFull++;
            }

            // 5. In each media section, switch on the cameras the layout needs and put each in its window.
            function isWide(o) { var s = seqFor(o.item); return !!s && populatedTracks(s) > 1; }
            function byLiveThenTrack(a, b) { return (a.wasOff - b.wasOff) || ((a.y169 === undefined ? 0 : a.y169) - (b.y169 === undefined ? 0 : b.y169)) || (a.track - b.track); }   // in a layout frame: top to bottom as the editor had them
            var k3 = CFG.rowH3 / srcH;
            for (i = 0; i < all.length; i++) if (all[i].inSeg) { all[i].wide = isWide(all[i]); all[i].wasOff = all[i].clip.disabled ? 1 : 0; }
            for (var g = 0; g < segs.length; g++) {
                var L5 = segs[g].layout, need = L5 === "pip" ? 3 : (L5 === "mid3" ? 2 : 1);
                if (L5 === "full") continue;
                var cams = [], cuts = [segs[g].s, segs[g].e];
                for (i = 0; i < all.length; i++) if (all[i].inSeg === segs[g]) { cams.push(all[i]); cuts.push(all[i].s); cuts.push(all[i].e); }
                cuts.sort(function (a, b) { return a - b; });
                for (var u = 0; u + 1 < cuts.length; u++) {
                    if (cuts[u + 1] - cuts[u] < EPS) continue;
                    var mid = (cuts[u] + cuts[u + 1]) / 2, singles = [], wides = [];
                    for (i = 0; i < cams.length; i++) {
                        if (mid < cams[i].s || mid > cams[i].e) continue;
                        if (cams[i].wide) wides.push(cams[i]); else singles.push(cams[i]);
                    }
                    if (!singles.length) continue;
                    singles.sort(byLiveThenTrack);
                    if (singles[0].wasOff && L5 === "2up") review.push(tc(cuts[u]) + "  No single camera was on over the media, so " + singles[0].name + " was turned on. Switch it if someone else is talking.");
                    if (singles.length < need) review.push(tc(cuts[u]) + "  The " + nameOf(L5) + " layout needs " + need + " single cameras; only " + singles.length + " here.");
                    for (i = 0; i < singles.length; i++) {
                        var cam = singles[i];
                        cam.clip.disabled = i >= need;
                        if (i >= need) continue;
                        if (L5 === "2up") { setPos(cam.clip, CFG.speakerPos); continue; }
                        setScale(cam.clip, cam.base * k3);
                        if (i === 0) { setPos(cam.clip, [0.5, CFG.rows3[0]]); setCrop(cam.clip, 0, 0, 0, 0); }
                        else if (L5 === "mid3") { setPos(cam.clip, [0.5, CFG.rows3[2]]); setCrop(cam.clip, 0, 0, 0, 0); }
                        else if (i === 1) { setPos(cam.clip, [CFG.pipX[0], CFG.rows3[2]]); setCrop(cam.clip, 0, 0, CFG.pipCrop[0], 0); }
                        else { setPos(cam.clip, [CFG.pipX[1], CFG.rows3[2]]); setCrop(cam.clip, CFG.pipCrop[1], 0, 0, 0); }
                    }
                    for (i = 0; i < wides.length; i++) wides[i].clip.disabled = true;
                }
            }
            if (anyStacked) review.push("In 3-UP and PIP media sections the camera that was live is on top, the others follow track order. Swap positions if needed.");

            // 6. Remove the 16x9 logo overlay.
            for (i = 0; i < toRemove.length; i++) { try { toRemove[i].clip.remove(false, false); nRemoved++; } catch (e1) {} }

            // 7. Swap 16x9 end cards for the 9x16 version with the same name prefix (NEXT-LEVEL, BULWARK-DAILY, ...).
            function audioSnapshot() {
                var m = {};
                for (var a = 0; a < seq.audioTracks.numTracks; a++) {
                    var at = seq.audioTracks[a];
                    for (var b = 0; b < at.clips.numItems; b++) m[a + "/" + at.clips[b].start.ticks + "/" + at.clips[b].name] = true;
                }
                return m;
            }
            for (i = 0; i < cardsToSwap.length; i++) {
                var card = cardsToSwap[i];
                var repl = showCard || match916(card.name);
                if (!repl) { review.push(tc(card.s) + "  No 9x16 end card for " + showBinName.replace(/^9x16\s+/i, "") + " or matching " + card.name + "; swap it by hand."); continue; }
                if (!showCard) review.push(tc(card.s) + "  " + showBinName.replace(/^9x16\s+/i, "") + " has no 9x16 end card in \"" + (cards916 ? cards916.name : CFG.endCards916Bin) + "\", so " + repl.name + " (matching the 16x9 card) was used.");
                var track = seq.videoTracks[card.track], hadAudio = audioSnapshot();
                var oldHasAudio = false, key;
                for (key in hadAudio) if (key.indexOf("/" + card.name) > 0) oldHasAudio = true;
                card.clip.remove(false, false);
                track.overwriteClip(repl, time(card.s));
                var placed = null;
                for (c = 0; c < track.clips.numItems; c++) if (Math.abs(track.clips[c].start.seconds - card.s) < EPS) placed = track.clips[c];
                if (!placed) { review.push(tc(card.s) + "  Could not place " + repl.name + "; add it by hand."); continue; }
                if (placed.end.seconds > card.e + EPS) placed.end = time(card.e);
                var rs = pixelSize(repl);
                setScale(placed, rs ? Math.max(CFG.width / rs[0], CFG.height / rs[1]) * 100 : 50);
                // the old card's audio is still on the timeline, so drop the copy that came in with the new one
                if (oldHasAudio) {
                    for (var a2 = 0; a2 < seq.audioTracks.numTracks; a2++) {
                        var at2 = seq.audioTracks[a2];
                        for (var b2 = at2.clips.numItems - 1; b2 >= 0; b2--) {
                            var ac = at2.clips[b2];
                            if (!hadAudio[a2 + "/" + ac.start.ticks + "/" + ac.name] && Math.abs(ac.start.seconds - card.s) < EPS) ac.remove(false, false);
                        }
                    }
                }
                nCards++;
            }

            // 8. Lay the show's 2-up frame over every media segment, on the first free track above the media.
            var nFrames = 0;
            function freeTrack(sg2) {
                for (var x = sg2.top + 1; x < seq.videoTracks.numTracks; x++) {
                    var cl = seq.videoTracks[x].clips, busy = false;
                    for (var y = 0; y < cl.numItems; y++) if (cl[y].start.seconds < sg2.e - EPS && cl[y].end.seconds > sg2.s + EPS) { busy = true; break; }
                    if (!busy) return x;
                }
                return -1;
            }
            {
                for (g = 0; g < segs.length; g++) {
                    if (segs[g].layout === "full") continue;
                    var frame2up = frameFor(segs[g].layout);
                    if (!frame2up) { review.push(tc(segs[g].s) + "  \"" + showBinName + "\" has no " + nameOf(segs[g].layout) + " frame, so no frame was placed over this media section."); continue; }
                    var ti = freeTrack(segs[g]);
                    if (ti < 0) {
                        try {
                            app.enableQE();
                            var n0 = seq.videoTracks.numTracks;
                            qe.project.getActiveSequence().addTracks(1, n0, 0, 0, 0, 0, 0);
                            if (seq.videoTracks.numTracks > n0) ti = n0;
                        } catch (e2) {}
                    }
                    if (ti < 0) { review.push(tc(segs[g].s) + "  No empty video track above the media for the frame. Add a track and drop in " + frame2up.name + "."); continue; }
                    var ft = seq.videoTracks[ti];
                    ft.overwriteClip(frame2up, time(segs[g].s));
                    for (c = 0; c < ft.clips.numItems; c++) {
                        if (Math.abs(ft.clips[c].start.seconds - segs[g].s) < EPS) { ft.clips[c].end = time(segs[g].e); nFrames++; break; }
                    }
                }
            }

            // 9. Wide shots: swap each wide clip for the vertical version of that nest, building the nest if it does not exist.
            var nests = {}, nWide = 0, madeNests = [], usedNests = [];
            $.bulwark._run = { built: {}, fresh: CFG.forceBuild || rebuild === true || rebuild === "true" };
            for (i = 0; i < wideClips.length; i++) {
                var wc = wideClips[i], wsq = seqFor(wc.item), nid = wsq.sequenceID;
                if (!(nid in nests)) {
                    var fresh = CFG.forceBuild || rebuild === true || rebuild === "true";
                    var vn = fresh ? null : verticalLayerIn(wsq), run = $.bulwark._run;
                    if (run.built[nid]) { vn = { seq: run.built[nid], offset: 0 }; madeNests.push(vn.seq.name); }      // built a moment ago, inside another wide
                    if (!vn && !(rebuild === true || rebuild === "true")) { var ex = seqNamed(wsq.name + " VERT"); if (ex && ex.sequenceID !== seq.sequenceID) vn = { seq: ex, offset: 0 }; }
                    if (!vn) { vn = buildVerticalNest(wsq, showBin, review, order); if (vn && vn.made) { madeNests.push(vn.seq.name); run.built[nid] = vn.seq; } }
                    else if (!run.built[nid]) usedNests.push(vn.seq.name);
                    nests[nid] = vn;
                }
                var nst = nests[nid];
                if (!nst) { review.push(tc(wc.s) + "  Could not build a vertical version of \"" + wsq.name + "\"; the wide shot is a centre crop."); continue; }
                var inSec = wc.clip.inPoint.seconds + nst.offset, wasOff = wc.clip.disabled, wtrack = seq.videoTracks[wc.track];
                var pi = nst.seq.projectItem;
                wc.clip.remove(false, false);
                pi.setInPoint(inSec, 4);
                pi.setOutPoint(inSec + (wc.e - wc.s), 4);
                var put = overwriteVideo(seq, wc.track, pi, wc.s, wc.e);
                if (!put) { review.push(tc(wc.s) + "  Could not place the vertical wide shot; add \"" + nst.seq.name + "\" by hand."); continue; }
                if (Math.abs(put.end.seconds - wc.e) > EPS) put.end = time(wc.e);
                put.disabled = wasOff;
                nWide++;
            }
            for (var nk in nests) if (nests[nk]) { try { nests[nk].seq.projectItem.clearInPoint(4); nests[nk].seq.projectItem.clearOutPoint(4); } catch (e3) {} }
            app.project.openSequence(seq.sequenceID);

            // 9b. Wide shots as a stack of the solo cameras (see stackSolos).
            var stacked = soloWides.length ? stackSolos(seq, showBin, order, soloWides, review) : { n: 0, names: [] };
            var nSolo = stacked.n, soloNames = stacked.names;
            nFull += soloWides.length - nSolo;

            // 10. Full-screen images (no background plate): sharp copy over a blurred copy that fills the frame.
            var nBlur = 0;
            for (i = 0; i < fullStills.length; i++) if (blurBehind(seq, fullStills[i], review)) nBlur++;

            // last of all (the steps above pair clips of the copy with the original by their times): the frame rate of the footage
            var rateNote = $.bulwark.matchRate(seq);
            notes.push("Created \"" + seq.name + "\" (" + CFG.width + "x" + CFG.height + ").");
            if (rateNote) notes.push(rateNote);
            notes.push(nFull + " camera clips scaled to fill.");
            if (nSolo) notes.push(nSolo + " wide shot" + (nSolo === 1 ? "" : "s") + " rebuilt as a stack of the solo cameras (" + soloNames.join(", ") + ", top to bottom); the wide clip is still there, switched off.");
            if (nAngle) notes.push(nAngle + " multicam clip" + (nAngle === 1 ? "" : "s") + " swapped for the camera or wide shot " + (nAngle === 1 ? "it shows." : "each one shows."));
            if (nMulticam) review.push(nMulticam + " multicam clip" + (nMulticam === 1 ? " was" : "s were") + " scaled to fill like a single camera, because the panel could not tell which angle " + (nMulticam === 1 ? "it shows" : "they show") + ": if one shows a 2-box or media, lay that one out by hand (or name the multicam sequence 2-up, 3-up, 2-box or 3-box and it is treated as the wide shot).");
            if (nWide) notes.push(nWide + " wide shots now use \"" + (madeNests.length ? madeNests.join(", ") : usedNests.join(", ")) + "\"" + (madeNests.length ? " (new: check each person's framing in it once)." : "."));
            var usedNames = [];
            for (var un in used) usedNames.push((segs.length > 1 ? used[un] + " " : "") + nameOf(un));
            if (segs.length) notes.push(segs.length + " media section" + (segs.length === 1 ? "" : "s") + " (" + usedNames.join(", ") + "): " + nMedia + " media clips fitted, " + nFrames + " frame" + (nFrames === 1 ? "" : "s") + " added.");
            if (nBlur) notes.push(nBlur + " full-screen image" + (nBlur === 1 ? "" : "s") + " put over a blurred copy.");
            if (nRemoved - nFrames169 > 0) notes.push((nRemoved - nFrames169) + " logo overlay clips removed.");
            if (nFrames169) notes.push(nFrames169 + " 16x9 layout frame" + (nFrames169 === 1 ? "" : "s") + " replaced with the 9x16 frame; the people in " + (nFrames169 === 1 ? "it" : "them") + " keep their top-to-bottom order.");
            if (nCards) notes.push(nCards + " end card" + (nCards === 1 ? "" : "s") + " swapped to 9x16.");
            if (nGraphics) notes.push(nGraphics + " text/graphic clips left as they were.");
            return "OK|" + notes.join("\n") + "|" + review.join("\n");
        } catch (err) {
            return "ERR|" + String(err) + (err && err.line ? " (line " + err.line + ")" : "") + (notes.length ? "\n" + notes.join("\n") : "");
        }
    };
})();
