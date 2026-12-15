// Bulwark Caption Tools - runs inside Premiere Pro.
// Sets the "Outline Width" control on every Motion Graphics Template clip that has one.
$.bulwark = $.bulwark || {};
$.bulwark.setOutline = function (width, scope) {
    var updated = 0, noControl = 0, notGraphic = 0;
    try {
        var seq = app.project.activeSequence;
        if (!seq) return "0|0|0|No sequence is open.";
        var clips = [];
        if (scope === "selected") {
            var sel = [];
            try { sel = seq.getSelection(); } catch (e) {}
            for (var i = 0; i < sel.length; i++) clips.push(sel[i]);
            if (!clips.length) return "0|0|0|Nothing is selected in the timeline.";
        } else {
            for (var t = 0; t < seq.videoTracks.numTracks; t++) {
                var tr = seq.videoTracks[t];
                for (var c = 0; c < tr.clips.numItems; c++) clips.push(tr.clips[c]);
            }
        }
        for (var k = 0; k < clips.length; k++) {
            var mgt = null;
            try { mgt = clips[k].getMGTComponent(); } catch (e2) {}
            if (!mgt) { notGraphic++; continue; }
            var props = mgt.properties, done = false;
            for (var q = 0; q < props.numItems; q++) {
                if (props[q].displayName === "Outline Width") { props[q].setValue(width, 1); done = true; break; }
            }
            if (done) updated++; else noControl++;
        }
        return updated + "|" + noControl + "|" + notGraphic + "|";
    } catch (err) {
        return updated + "|" + noControl + "|" + notGraphic + "|" + String(err);
    }
};

// ---------------------------------------------------------------------------------------------------------
// Clips and captions (v2). Everything below talks to the panel in plain "OK|..." / "ERR|message" strings.
// ---------------------------------------------------------------------------------------------------------
(function () {
    var TICKS = 254016000000;

    function seqById(id) {
        for (var i = 0; i < app.project.sequences.numSequences; i++) if (app.project.sequences[i].sequenceID === id) return app.project.sequences[i];
        return null;
    }
    function frameSecs(seq) { return Number(seq.timebase) / TICKS; }
    function onFrame(seq, secs) { var tb = Number(seq.timebase); return Math.round(secs * TICKS / tb) * tb / TICKS; }
    function timeAt(secs) { var t = new Time(); t.ticks = String(Math.round(secs * TICKS)); return t; }
    function clean(s) { return String(s).replace(/[|\r\n]/g, " "); }

    // ---- the open sequence ----
    $.bulwark.seqInfo = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var st = seq.getSettings();
            return "OK|" + seq.sequenceID + "|" + (Number(seq.end) / TICKS) + "|" + frameSecs(seq) + "|" + st.videoFrameWidth + "|" + st.videoFrameHeight + "|" + clean(seq.name);
        } catch (e) { return "ERR|" + e; }
    };

    // Writes the open sequence's sound to a small mono WAV for the transcriber. Premiere is busy while it exports.
    $.bulwark.exportAudio = function (outPath) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var names = ["Contents/Settings/EncoderPresets/", "Settings/EncoderPresets/"], preset = null;
            for (var i = 0; i < names.length && !preset; i++) {
                var f = new File(app.path + names[i] + "WAV_Mono_16bit_16kHz.epr");
                if (!f.exists) f = new File(app.path + "/" + names[i] + "WAV_Mono_16bit_16kHz.epr");
                if (f.exists) preset = f;
            }
            if (!preset) return "ERR|Premiere's WAV export preset was not found.";
            var out = new File(outPath);
            if (out.exists) out.remove();
            var r = seq.exportAsMediaDirect(outPath, preset.fsName, 0);
            if (!new File(outPath).exists) return "ERR|Premiere could not export the audio (" + r + ").";
            return "OK";
        } catch (e) { return "ERR|" + e; }
    };

    // where the playhead is, in seconds, with the sequence it belongs to: "OK|id|seconds"
    $.bulwark.playhead = function () {
        try { var seq = app.project.activeSequence; return seq ? "OK|" + seq.sequenceID + "|" + (Number(seq.getPlayerPosition().ticks) / TICKS) : "ERR|"; } catch (e) { return "ERR|" + e; }
    };
    // Saves a picture of the moment under the playhead as <basePath>.png.
    // wide = true (a solo shot): when the picture on screen is a single camera's nest, the frame comes from that
    // nest itself, so it is the full 16x9 camera shot and not the zoomed-in vertical crop. Otherwise, and for anything
    // else on screen (2-ups, media, multicam), it is the vertical frame as rendered.
    // Returns "OK|seconds|width|height|source or render|sequence name"
    function tcOf(seq, secs) {
        var tb = Number(seq.timebase), fps = Math.round(TICKS / tb), f = Math.round(secs * TICKS / tb);
        function two(n) { return (n < 10 ? "0" : "") + n; }
        return two(Math.floor(f / fps / 3600)) + ":" + two(Math.floor(f / fps / 60) % 60) + ":" + two(Math.floor(f / fps) % 60) + ":" + two(f % fps);
    }
    // Captions, titles and other text on screen at a moment: switched off for a clean picture, then back on.
    function textOff(seq, t) {
        var off = [];
        for (var v = 0; v < seq.videoTracks.numTracks; v++) {
            var cl = seq.videoTracks[v].clips;
            for (var c = 0; c < cl.numItems; c++) {
                var k = cl[c];
                if (k.disabled || k.start.seconds > t + 0.0005 || k.end.seconds <= t + 0.0005) continue;
                var mgt = null;
                try { mgt = k.getMGTComponent(); } catch (e0) {}
                if (mgt || !k.projectItem || /^graphic$/i.test(String(k.name))) { k.disabled = true; off.push(k); }
            }
        }
        return off;
    }
    function textOn(list) { for (var i = 0; i < list.length; i++) { try { list[i].disabled = false; } catch (e) {} } }
    function nestOf(item) {
        if (!item) return null;
        for (var i = 0; i < app.project.sequences.numSequences; i++) {
            var ns = app.project.sequences[i];
            if (ns.projectItem && ns.projectItem.nodeId === item.nodeId) return ns;
        }
        return null;
    }
    $.bulwark.grabFrame = function (basePath, wide) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            app.enableQE();
            var old = new File(basePath + ".png");
            if (old.exists) old.remove();
            var st = seq.getSettings(), pos = seq.getPlayerPosition(), t = Number(pos.ticks) / TICKS, how = "render";
            if (seq.frameSizeHorizontal > seq.frameSizeVertical) {
                // parked inside a 16x9 sequence (a camera's nest, the 16x9 edit): its frame, as it is
                var hq = qe.project.getActiveSequence(), hh = textOff(seq, t);
                try { hq.exportFramePNG(hq.CTI.timecode, basePath); } finally { textOn(hh); }
                return "OK|" + t + "|" + st.videoFrameWidth + "|" + st.videoFrameHeight + "|source|" + clean(seq.name);
            }
            if (wide) {
                // the picture on top at this moment
                var top = null;
                for (var tr = seq.videoTracks.numTracks - 1; tr >= 0 && !top; tr--) {
                    var cl = seq.videoTracks[tr].clips;
                    for (var c = 0; c < cl.numItems; c++) {
                        var k = cl[c];
                        if (k.disabled || !k.projectItem || k.start.seconds > t + 0.0005 || k.end.seconds <= t + 0.0005 || /adjustment layer/i.test(k.name)) continue;
                        var mgt = null;
                        try { mgt = k.getMGTComponent(); } catch (e0) {}
                        if (!mgt) { top = k; break; }
                    }
                }
                var ns = top ? nestOf(top.projectItem) : null, pop = 0;
                if (ns) for (var v = 0; v < ns.videoTracks.numTracks; v++) if (ns.videoTracks[v].clips.numItems) pop++;
                if (ns && pop === 1 && ns.frameSizeHorizontal > ns.frameSizeVertical) {
                    var at = top.inPoint.seconds + (t - top.start.seconds);
                    app.project.openSequence(ns.sequenceID);
                    qe.project.getActiveSequence().exportFramePNG(tcOf(ns, at), basePath);
                    app.project.openSequence(seq.sequenceID);
                    try { app.project.activeSequence.setPlayerPosition(pos.ticks); } catch (e1) {}
                    how = "source";
                }
            }
            if (how === "render") {
                var hidden = textOff(seq, t);
                try { var q = qe.project.getActiveSequence(); q.exportFramePNG(q.CTI.timecode, basePath); } finally { textOn(hidden); }
            }
            return "OK|" + t + "|" + st.videoFrameWidth + "|" + st.videoFrameHeight + "|" + how + "|" + clean(seq.name);
        } catch (e) { return "ERR|" + e + (e.line ? " (line " + e.line + ")" : ""); }
    };
    // Picture options for a thumbnail: several frames of every person in the open vertical clip, and of its media.
    // People come from their own camera nests (the full 16x9 shot); media from the vertical frame as rendered.
    // Writes <dir>/pick_N.png and returns "OK" then one line per picture:
    //   file<TAB>who<TAB>seconds in the clip<TAB>source|render<TAB>shot kind<TAB>region (whole|top|middle|bottom)
    function shotKindAt(seq, t) {
        var kind = 1;
        for (var v = 0; v < seq.videoTracks.numTracks; v++) {
            var cl = seq.videoTracks[v].clips;
            for (var c = 0; c < cl.numItems; c++) {
                var k = cl[c];
                if (k.disabled || !k.projectItem || k.start.seconds > t || k.end.seconds <= t) continue;
                kind = Math.max(kind, layoutIn(k.name) || nestLayout(k.projectItem));
            }
        }
        return kind;
    }
    // n moments spread across a list of stretches [{ s, e }], keeping clear of the cuts.
    // phase (0 to 1) slides every moment along, so asking again gives different frames.
    function spread(spans, n, phase) {
        phase = phase === undefined ? 0.5 : phase;
        var usable = [], total = 0, i, out = [];
        for (i = 0; i < spans.length; i++) {
            var a = spans[i].s + 0.4, b = spans[i].e - 0.4;
            if (b - a > 0.2) { usable.push({ a: a, b: b, src: spans[i] }); total += b - a; }
        }
        if (!usable.length) return out;
        n = Math.max(1, Math.min(n, Math.floor(total / 0.7) + 1));
        for (var k = 0; k < n; k++) {
            var at = total * (k + phase) / n, acc = 0;
            for (i = 0; i < usable.length; i++) {
                var len = usable[i].b - usable[i].a;
                if (at <= acc + len || i === usable.length - 1) { out.push({ t: usable[i].a + Math.min(len, at - acc), src: usable[i].src }); break; }
                acc += len;
            }
        }
        return out;
    }
    $.bulwark.subjectFrames = function (dir, per, phase) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            if (seq.frameSizeVertical <= seq.frameSizeHorizontal) return "ERR|This sequence is 16x9. Open the vertical clip to make a thumbnail from it.";
            nestLayouts = {};
            var people = {}, order = [], media = [], t, c, pos = seq.getPlayerPosition();
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var cl = seq.videoTracks[t].clips;
                for (c = 0; c < cl.numItems; c++) {
                    var k = cl[c], name = String(k.name);
                    if (k.disabled || !k.projectItem || /adjustment layer/i.test(name)) continue;
                    var mgt = null;
                    try { mgt = k.getMGTComponent(); } catch (e0) {}
                    if (mgt) continue;
                    var ns = nestOf(k.projectItem);
                    if (ns) {
                        var pop = 0;
                        for (var v = 0; v < ns.videoTracks.numTracks; v++) if (ns.videoTracks[v].clips.numItems) pop++;
                        if (pop !== 1 || ns.frameSizeHorizontal <= ns.frameSizeVertical) continue;        // a wide or multicam nest is not one person
                        if (!people[ns.sequenceID]) { people[ns.sequenceID] = { name: ns.name, seq: ns, spans: [] }; order.push(ns.sequenceID); }
                        people[ns.sequenceID].spans.push({ s: k.start.seconds, e: k.end.seconds, inP: k.inPoint.seconds });
                    } else if (!/frame|background|logo|overlay|watermark|divider|pip|[23]\s*-?\s*up|end.?card|next.?level|insta|reel|outro/i.test(name)) {
                        media.push({ s: k.start.seconds, e: k.end.seconds });
                    }
                }
            }
            app.enableQE();
            var lines = ["OK"], n = 0, i, j;
            for (i = 0; i < order.length; i++) {
                var who = people[order[i]], picks = spread(who.spans, per, phase);
                if (!picks.length) continue;
                app.project.openSequence(who.seq.sequenceID);
                var q = qe.project.getActiveSequence();
                for (j = 0; j < picks.length; j++) {
                    var base = dir + "/pick_" + (n++);
                    var old = new File(base + ".png"); if (old.exists) old.remove();
                    q.exportFramePNG(tcOf(who.seq, picks[j].src.inP + (picks[j].t - picks[j].src.s)), base);
                    lines.push([base + ".png", clean(who.name), picks[j].t.toFixed(2), "source", 1, "whole"].join("\t"));
                }
            }
            app.project.openSequence(seq.sequenceID);
            if (media.length) {
                var mq = qe.project.getActiveSequence(), mp = spread(media, Math.max(5, per), phase);
                for (j = 0; j < mp.length; j++) {
                    var kind = shotKindAt(seq, mp[j].t), mbase = dir + "/pick_" + (n++);
                    var mold = new File(mbase + ".png"); if (mold.exists) mold.remove();
                    var hid = textOff(seq, mp[j].t);
                    try { mq.exportFramePNG(tcOf(seq, mp[j].t), mbase); } finally { textOn(hid); }
                    lines.push([mbase + ".png", "Media", mp[j].t.toFixed(2), "render", kind, kind === 2 ? "bottom" : (kind === 3 ? "middle" : "whole")].join("\t"));
                }
            }
            try { app.project.activeSequence.setPlayerPosition(pos.ticks); } catch (e1) {}
            if (lines.length === 1) return "ERR|No people or media were found in this clip to take pictures from.";
            return lines.join("\n");
        } catch (e) { return "ERR|" + e + (e.line ? " (line " + e.line + ")" : ""); }
    };
    // The headline already on a vertical clip is a text graphic whose words Premiere will not hand to a script.
    // So two frames are saved for the panel to read: one with only that graphic's text showing (<base>_a.png), one
    // with no text at all (<base>_b.png). The words on the first and not the second are the headline.
    // Returns "OK|a|b|how far down the frame the text sits (0-1, or -1)|sequence name", or "NONE|sequence name"
    // when the clip has no headline graphic.
    $.bulwark.headlineFrames = function (base) {
        var changed = [];
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            if (seq.frameSizeVertical <= seq.frameSizeHorizontal) return "FLAT|" + clean(seq.name);
            var best = null, v, c;
            for (v = 0; v < seq.videoTracks.numTracks; v++) {
                var cl = seq.videoTracks[v].clips;
                for (c = 0; c < cl.numItems; c++) {
                    var k = cl[c];
                    if (k.disabled || k.projectItem || !/^graphic$/i.test(String(k.name))) continue;
                    var isText = false;
                    for (var a = 0; a < k.components.numItems; a++) if (k.components[a].displayName === "Text") isText = true;
                    if (isText && (!best || k.end.seconds - k.start.seconds > best.end.seconds - best.start.seconds)) best = k;
                }
            }
            if (!best) return "NONE|" + clean(seq.name);
            var t = Math.min(best.start.seconds + (best.end.seconds - best.start.seconds) / 2, best.start.seconds + 2), posY = -1;
            for (var a2 = 0; a2 < best.components.numItems; a2++) {
                if (best.components[a2].displayName !== "Text") continue;
                var tp = best.components[a2].properties;
                for (var p2 = 0; p2 < tp.numItems; p2++) if (tp[p2].displayName === "Position") { try { var pv = tp[p2].getValue(); if (pv && pv.length === 2) posY = Number(pv[1]); } catch (e5) {} break; }
                break;
            }
            app.enableQE();
            var q = qe.project.getActiveSequence(), tc = tcOf(seq, t), i;
            for (i = 0; i < 2; i++) { var f = new File(base + (i ? "_b" : "_a") + ".png"); if (f.exists) f.remove(); }
            var others = textOff(seq, t);                // every caption, title and graphic at that moment...
            changed = others;
            best.disabled = false;                       // ...except the headline
            q.exportFramePNG(tc, base + "_a");
            best.disabled = true;
            q.exportFramePNG(tc, base + "_b");
            textOn(others); changed = [];
            return "OK|" + base + "_a.png|" + base + "_b.png|" + posY + "|" + clean(seq.name);
        } catch (e) { textOn(changed); return "ERR|" + e + (e.line ? " (line " + e.line + ")" : ""); }
    };
    $.bulwark.jump = function (secs) {
        try { app.project.activeSequence.setPlayerPosition(String(Math.round(secs * TICKS))); return "OK"; } catch (e) { return "ERR|" + e; }
    };
    // In and out points of the open sequence around a section (seconds), and the playhead at its start.
    $.bulwark.markRange = function (a, b) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            seq.setInPoint(String(Math.round(a * TICKS))); seq.setOutPoint(String(Math.round(b * TICKS)));
            seq.setPlayerPosition(String(Math.round(a * TICKS)));
            return "OK";
        } catch (e) { return "ERR|" + e; }
    };
    $.bulwark.openSeq = function (id) {
        try { app.project.openSequence(id); return "OK"; } catch (e) { return "ERR|" + e; }
    };

    // ---- cut one clip: a trimmed duplicate of the source sequence, filed in its own bin ----
    function binNamed(name) {
        var root = app.project.rootItem;
        for (var i = 0; i < root.children.numItems; i++) {
            var c = root.children[i];
            if (c.type === 2 && c.name === name) return c;
        }
        return root.createBin(name);
    }
    function eachTrack(seq, fn) {
        var t;
        for (t = 0; t < seq.videoTracks.numTracks; t++) fn(seq.videoTracks[t], true);
        for (t = 0; t < seq.audioTracks.numTracks; t++) fn(seq.audioTracks[t], false);
    }
    $.bulwark.cutClip = function (srcId, name, inSecs, outSecs, binName) {
        try {
            var src = seqById(srcId);
            if (!src) return "ERR|The episode sequence is no longer in the project.";
            var before = {}, i;
            for (i = 0; i < app.project.sequences.numSequences; i++) before[app.project.sequences[i].sequenceID] = 1;
            src.clone();
            var seq = null;
            for (i = 0; i < app.project.sequences.numSequences; i++) if (!before[app.project.sequences[i].sequenceID]) seq = app.project.sequences[i];
            if (!seq) return "ERR|Premiere did not duplicate the sequence.";
            seq.name = name;
            if ($.bulwark.matchRate) $.bulwark.matchRate(seq);      // the clip runs at the frame rate of its footage
            app.project.openSequence(seq.sequenceID);
            app.enableQE();
            var q = qe.project.getActiveSequence();
            seq = app.project.activeSequence;
            if (!q || seq.name !== name) return "ERR|Could not open the duplicate to trim it.";
            eachTrack(seq, function (tr) { try { tr.setTargeted(true, true); } catch (e1) {} });

            var fr = frameSecs(seq), end = Number(seq.end) / TICKS;
            var a = onFrame(seq, Math.max(0, inSecs)), b = Math.min(onFrame(seq, outSecs), end);
            if (b - a < fr * 2) return "ERR|That clip has no length.";
            if (b < end - fr / 2) { seq.setInPoint(b); seq.setOutPoint(end + 10); q.extract(); }      // tail first
            if (a > fr / 2) { seq.setInPoint(0); seq.setOutPoint(a); q.extract(); }                    // then the head

            // Extract can leave a one-frame gap at the head and sound running a frame past the picture: tidy both.
            var vStart = 1e9, vEnd = 0;
            for (var t = 0; t < seq.videoTracks.numTracks; t++) {
                var vt = seq.videoTracks[t];
                for (var c = 0; c < vt.clips.numItems; c++) {
                    vStart = Math.min(vStart, vt.clips[c].start.seconds); vEnd = Math.max(vEnd, vt.clips[c].end.seconds);
                }
            }
            if (vStart === 1e9) return "ERR|Nothing was left after trimming.";
            if (vStart > 0.0005) {
                eachTrack(seq, function (tr) {
                    for (var j = 0; j < tr.clips.numItems; j++) {
                        var st = tr.clips[j].start.seconds;
                        tr.clips[j].move(-(j === 0 && st < vStart + fr ? st : vStart));     // the first clip of a track goes exactly to 0
                    }
                });
                vEnd -= vStart;
            }
            for (var at = 0; at < seq.audioTracks.numTracks; at++) {
                var tr2 = seq.audioTracks[at];
                for (var k = tr2.clips.numItems - 1; k >= 0; k--) {
                    var cl = tr2.clips[k];
                    if (cl.start.seconds >= vEnd - 0.0005) { cl.remove(false, false); continue; }
                    if (cl.end.seconds > vEnd + 0.0005) { var e2 = cl.end; e2.seconds = vEnd; cl.end = e2; }
                }
            }
            try { seq.setInPoint(0); seq.setOutPoint(vEnd); } catch (e3) {}
            try { seq.projectItem.moveBin(binNamed(binName)); } catch (e4) {}
            return "OK|" + seq.sequenceID + "|" + vEnd;
        } catch (e) { return "ERR|" + e + (e.line ? " (line " + e.line + ")" : ""); }
    };

    // ---- captions: the Bulwark Word Fill template, one clip per caption, on its own track ----
    function toJSON(v) {
        if (v === null || v === undefined) return "null";
        if (typeof v === "string") return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
        if (typeof v === "number" || typeof v === "boolean") return String(v);
        var parts = [], k;
        if (v instanceof Array) { for (k = 0; k < v.length; k++) parts.push(toJSON(v[k])); return "[" + parts.join(",") + "]"; }
        for (k in v) if (v.hasOwnProperty(k)) parts.push(toJSON(k) + ":" + toJSON(v[k]));
        return "{" + parts.join(",") + "}";
    }
    // ExtendScript has no JSON.parse. The text comes from a template clip in the project, so it is checked to be
    // nothing but JSON (the test from json2.js) before it is evaluated; anything else is refused, not run.
    function fromJSON(s) {
        s = String(s);
        var bare = s.replace(/\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g, "@")
                    .replace(/"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g, "]")
                    .replace(/(?:^|:|,)(?:\s*\[)+/g, "");
        if (!/^[\],:{}\s]*$/.test(bare)) throw new Error("That clip's text settings are not in a form this panel can read.");
        return eval("(" + s + ")");
    }

    // data: one caption per line, "start<TAB>end<TAB>TEXT<TAB>word timings<TAB>height share (optional; else yShare)". track: -1 on the first batch (a new top track
    // is made if the top one is in use), afterwards the track the first batch reported.
    $.bulwark.placeCaptions = function (mogrtPath, track, data, size, outline, yShare) {
        var placed = 0;
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var mogrt = new File(mogrtPath);
            if (!mogrt.exists) return "ERR|The caption template is missing. Reinstall the panel.";
            if (track < 0) {
                track = seq.videoTracks.numTracks - 1;
                if (seq.videoTracks[track].clips.numItems > 0) {
                    app.enableQE();
                    qe.project.getActiveSequence().addTracks(1, seq.videoTracks.numTracks, 0, 0, 0, 0, 0);
                    seq = app.project.activeSequence;
                    track = seq.videoTracks.numTracks - 1;
                    if (seq.videoTracks[track].clips.numItems > 0) return "ERR|Could not add an empty track for the captions. Add a video track on top and try again.";
                }
            }
            var tr = seq.videoTracks[track], fr = frameSecs(seq);
            var binItem = tr.clips.numItems ? tr.clips[0].projectItem : null;
            var lines = String(data).split("\n"), docs = {}, index = null;

            function prm(props, name) { return index[name] === undefined ? null : props[index[name]]; }
            function setText(props, name, text, fontSize) {
                var pr = prm(props, name);
                if (!pr) return false;
                if (!docs[name]) docs[name] = fromJSON(pr.getValue());
                var v = docs[name];
                v.textEditValue = text;
                v.capPropTextRunCount = 1;
                v.fontTextRunLength = v.fontTextRunLength instanceof Array ? [text.length] : text.length;
                if (fontSize) v.fontSizeEditValue = [fontSize];
                pr.setValue(toJSON(v), 1);
                return true;
            }
            function colour(pr, r, g, b) { if (pr) try { pr.setColorValue(255, r, g, b, 1); } catch (e0) {} }
            function plain(pr, v) { if (pr) try { pr.setValue(v, 1); } catch (e0) {} }

            for (var i = 0; i < lines.length; i++) {
                var f = lines[i].split("\t");
                if (f.length < 4) continue;
                var s = Number(f[0]), e = Number(f[1]), clip = null;
                if (!binItem) {
                    clip = seq.importMGT(mogrt.fsName, timeAt(s).ticks, track, 0);
                    if (!clip) return "ERR|Premiere could not place the caption template.";
                    binItem = clip.projectItem;
                    tr = seq.videoTracks[track];
                } else {
                    // from the project item: no "loading template" window for every caption
                    binItem.setOutPoint(Math.max(fr, e - s + fr / 2), 4);
                    tr.overwriteClip(binItem, timeAt(s));
                    var n = tr.clips.numItems;
                    for (var k = n - 1; k >= 0 && !clip; k--) if (Math.abs(tr.clips[k].start.seconds - s) < fr / 2) clip = tr.clips[k];
                    if (!clip) return "ERR|A caption at " + s.toFixed(2) + "s was not placed.|" + track + "|" + placed;
                }
                if (Math.abs(clip.end.seconds - e) > 0.0005) { var en = clip.end; en.seconds = e; clip.end = en; }
                var mgt = clip.getMGTComponent();
                if (!mgt) return "ERR|The caption template did not load as a Motion Graphics Template.";
                var props = mgt.properties;
                if (!index) { index = {}; for (var q = 0; q < props.numItems; q++) index[props[q].displayName] = q; }
                if (!setText(props, "Caption", f[2], size)) return "ERR|The template has no Caption text control.";
                if (!setText(props, "Word Timing", f[3])) return "ERR|The template has no Word Timing control, so the highlight cannot follow the words.";
                plain(prm(props, "Outline Width"), outline);
                plain(prm(props, "Position"), [0.5, f.length > 4 && Number(f[4]) > 0 ? Number(f[4]) : yShare]);
                plain(prm(props, "Blur In"), false);
                colour(prm(props, "Text Color"), 255, 255, 255);
                colour(prm(props, "Highlight Color"), 255, 186, 46);
                colour(prm(props, "Highlight Color 2"), 255, 186, 46);
                colour(prm(props, "Outline Color"), 0, 0, 0);
                placed++;
            }
            return "OK|" + track + "|" + placed;
        } catch (err) { return "ERR|" + err + (err.line ? " (line " + err.line + ")" : "") + "|" + track + "|" + placed; }
    };

    // ---- where the picture cuts, and what kind of shot each stretch is ----
    // Looks at every picture clip in the open sequence (not captions, titles or adjustment layers).
    // Returns "OK|cut,cut,...|start:kind;start:kind;..." with kind 1 = one person full frame, 2 = 2-up, 3 = 3-UP or PIP.
    // A stretch is a 2-up / 3-UP when a frame with that in its name is over it, or it is a vertical nest holding one.
    function layoutIn(name) {
        if (/3\s*-?\s*up|pip/i.test(name)) return 3;
        if (/2\s*-?\s*up/i.test(name)) return 2;
        return 0;
    }
    var nestLayouts = {};
    function nestLayout(item) {
        if (!item) return 0;
        var id = item.nodeId;
        if (nestLayouts[id] !== undefined) return nestLayouts[id];
        var found = 0;
        for (var i = 0; i < app.project.sequences.numSequences && !found; i++) {
            var ns = app.project.sequences[i];
            if (!ns.projectItem || ns.projectItem.nodeId !== id) continue;
            for (var t = 0; t < ns.videoTracks.numTracks; t++) {
                for (var c = 0; c < ns.videoTracks[t].clips.numItems; c++) {
                    var k = ns.videoTracks[t].clips[c];
                    if (!k.disabled) found = Math.max(found, layoutIn(k.name));
                }
            }
            break;
        }
        nestLayouts[id] = found;
        return found;
    }
    $.bulwark.shotMap = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            nestLayouts = {};
            var clips = [], marks = {}, t, c, end = Number(seq.end) / TICKS;
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var tr = seq.videoTracks[t];
                for (c = 0; c < tr.clips.numItems; c++) {
                    var k = tr.clips[c];
                    if (k.disabled || !k.projectItem || /adjustment layer/i.test(k.name)) continue;
                    var mgt = null;
                    try { mgt = k.getMGTComponent(); } catch (e0) {}
                    if (mgt) continue;                                  // captions and other templates are not shots
                    var lay = layoutIn(k.name) || nestLayout(k.projectItem);
                    clips.push({ s: k.start.seconds, e: k.end.seconds, lay: lay });
                    marks[k.start.seconds.toFixed(4)] = 1; marks[k.end.seconds.toFixed(4)] = 1;
                }
            }
            var cuts = [];
            for (var m in marks) if (marks.hasOwnProperty(m)) cuts.push(Number(m));
            cuts.sort(function (a, b) { return a - b; });
            var segs = [], inner = [];
            for (var i = 0; i < cuts.length; i++) {
                var a = cuts[i], b = i + 1 < cuts.length ? cuts[i + 1] : end, mid = (a + b) / 2, kind = 1;
                if (b - a < 0.0005) continue;
                for (var j = 0; j < clips.length; j++) if (clips[j].s <= mid && clips[j].e > mid && clips[j].lay > kind) kind = clips[j].lay;
                segs.push(a.toFixed(4) + ":" + kind);
                if (a > 0.0005 && a < end - 0.0005) inner.push(a.toFixed(4));
            }
            return "OK|" + inner.join(",") + "|" + segs.join(";");
        } catch (e) { return "ERR|" + e + (e.line ? " (line " + e.line + ")" : ""); }
    };

    // ---- a drop shadow under every caption on a track (track -1: every caption in the sequence) ----
    // strength 0-100: from barely there to heavy. Captions that already have the shadow are set to the new strength.
    $.bulwark.shadowCaptions = function (track, strength) {
        strength = Math.max(0, Math.min(100, Number(strength)));
        if (isNaN(strength)) strength = 50;
        var opacity = 25 + 0.75 * strength, distance = 4 + 0.2 * strength, softness = 10 + 0.35 * strength;
        var done = 0, had = 0;
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            app.enableQE();
            var fx = qe.project.getVideoEffectByName("Drop Shadow");
            if (!fx) return "ERR|Premiere has no Drop Shadow effect to use.";
            var qseq = qe.project.getActiveSequence();
            function shadowOf(clip) {
                for (var a = 0; a < clip.components.numItems; a++) if (clip.components[a].displayName === "Drop Shadow") return clip.components[a];
                return null;
            }
            for (var t = 0; t < seq.videoTracks.numTracks; t++) {
                if (track >= 0 && t !== track) continue;
                var tr = seq.videoTracks[t], qt = qseq.getVideoTrackAt(t), qi = 0;
                for (var c = 0; c < tr.clips.numItems; c++) {
                    var clip = tr.clips[c], mgt = null;
                    try { mgt = clip.getMGTComponent(); } catch (e0) {}
                    if (!mgt) continue;
                    var comp = shadowOf(clip);
                    if (comp) had++;
                    else {
                        // the same clip in the other object model: QE items run in time order, gaps included
                        for (; qi < qt.numItems; qi++) {
                            var it = qt.getItemAt(qi);
                            if (it.type === "Clip" && Math.abs(it.start.secs - clip.start.seconds) < 0.001) { it.addVideoEffect(fx); qi++; break; }
                        }
                        comp = shadowOf(clip);
                        if (!comp) continue;
                    }
                    for (var p = 0; p < comp.properties.numItems; p++) {
                        var pr = comp.properties[p], n = pr.displayName;
                        try {
                            if (n === "Opacity") pr.setValue(opacity, true);
                            else if (n === "Direction") pr.setValue(135, true);
                            else if (n === "Distance") pr.setValue(distance, true);
                            else if (n === "Softness") pr.setValue(softness, true);
                        } catch (e1) {}
                    }
                    done++;
                }
            }
            return "OK|" + done + "|" + had;
        } catch (e) { return "ERR|" + e + (e.line ? " (line " + e.line + ")" : "") + "|" + done; }
    };

    // ---- the caption editor: read every caption in the open sequence, and write one back ----
    function textOf(pr) { try { return String(fromJSON(pr.getValue()).textEditValue || ""); } catch (e) { return ""; } }
    function controls(clip) {
        var mgt = null;
        try { mgt = clip.getMGTComponent(); } catch (e0) {}
        if (!mgt) return null;
        var cap = null, tim = null;
        for (var q = 0; q < mgt.properties.numItems; q++) {
            var n = mgt.properties[q].displayName;
            if (n === "Caption") cap = mgt.properties[q]; else if (n === "Word Timing") tim = mgt.properties[q];
        }
        return cap ? { cap: cap, tim: tim } : null;
    }
    // "OK" then one line per caption: track<TAB>start<TAB>end<TAB>text<TAB>word timings
    $.bulwark.listCaptions = function () {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var out = ["OK"];
            for (var t = 0; t < seq.videoTracks.numTracks; t++) {
                var tr = seq.videoTracks[t];
                for (var c = 0; c < tr.clips.numItems; c++) {
                    var k = tr.clips[c], ct = controls(k);
                    if (!ct) continue;
                    out.push([t, k.start.seconds.toFixed(4), k.end.seconds.toFixed(4), textOf(ct.cap).replace(/[\t\r\n]/g, " "), ct.tim ? textOf(ct.tim) : ""].join("\t"));
                }
            }
            return out.join("\n");
        } catch (e) { return "ERR|" + e; }
    };
    $.bulwark.setCaption = function (track, start, text, timing) {
        try {
            var seq = app.project.activeSequence;
            if (!seq) return "ERR|No sequence is open.";
            var tr = seq.videoTracks[track];
            if (!tr) return "ERR|That caption's track is gone. Load the captions again.";
            for (var c = 0; c < tr.clips.numItems; c++) {
                var k = tr.clips[c];
                if (Math.abs(k.start.seconds - start) > 0.002) continue;
                var ct = controls(k);
                if (!ct) break;
                function put(pr, value) {
                    var v = fromJSON(pr.getValue());
                    v.textEditValue = value; v.capPropTextRunCount = 1;
                    v.fontTextRunLength = v.fontTextRunLength instanceof Array ? [value.length] : value.length;
                    pr.setValue(toJSON(v), 1);
                }
                put(ct.cap, text);
                if (ct.tim && timing) put(ct.tim, timing);
                return "OK";
            }
            return "ERR|That caption has moved or been deleted. Load the captions again.";
        } catch (e) { return "ERR|" + e; }
    };
})();
