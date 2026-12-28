// Playwright's .webm -> an HEVC .mp4 that macOS plays (tag hvc1), with the sub-items as chapters and as a caption strip
// under the picture. The strip is added below the page, so nothing of the page is covered. Never H.264.
"use strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const FFMPEG = process.env.E2E_FFMPEG || "ffmpeg";
const FFPROBE = process.env.E2E_FFPROBE || "ffprobe";
const STRIP = 44;
// Captions quote the page's own words, so a font with Chinese comes first; with a Latin one those become "?".
const FONTS = [
  { file: "/System/Library/Fonts/STHeiti Medium.ttc", wide: true },
  { file: "/System/Library/Fonts/Hiragino Sans GB.ttc", wide: true },
  { file: "/System/Library/Fonts/Supplemental/Arial Unicode.ttf", wide: true },
  { file: "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", wide: true },
  { file: "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", wide: true },
  { file: "/System/Library/Fonts/Helvetica.ttc", wide: false },
  { file: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", wide: false },
];

let known = null;
/** What this ffmpeg offers: libx265 where it is built in, VideoToolbox's encoder on a Mac whose ffmpeg has none. */
export function encoder() {
  if (known) return known;
  let listed = "";
  try {
    listed = execFileSync(FFMPEG, ["-hide_banner", "-encoders"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new Error(`${FFMPEG} cannot be run: videos cannot be converted`);
  }
  let filters = "";
  try {
    filters = execFileSync(FFMPEG, ["-hide_banner", "-filters"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    // No captions then.
  }
  const forced = process.env.E2E_HEVC_ENCODER;
  const has = (name) => new RegExp(`\\s${name}\\s`).test(listed);
  const name = forced || (has("libx265") ? "libx265" : has("hevc_videotoolbox") ? "hevc_videotoolbox" : null);
  if (!name || !has(name)) throw new Error(`this ffmpeg has no HEVC encoder (libx265 or hevc_videotoolbox)${forced ? `: ${forced} was asked for` : ""}`);
  // Both for text on a flat background: x265's CRF, VideoToolbox's constant quality.
  const quality = name === "libx265" ? ["-crf", "26", "-preset", "medium"] : ["-q:v", "62", "-allow_sw", "1"];
  known = { name, quality, captions: /\sdrawtext\s/.test(filters) && /\spad\s/.test(filters), font: FONTS.find((font) => fs.existsSync(font.file)) ?? null };
  return known;
}

const seconds = (ms) => (Math.max(0, ms) / 1000).toFixed(2);
const latin = (text) => text.replace(/[^\x20-\x7e]/g, "?");
const oneLine = (text) => text.replace(/[\u0000-\u001f]/g, " ");

/**
 * @param marks  [{ id, name, pass, at, until }] in milliseconds from the start of the recording
 * @returns the facts ffprobe reports for the written file
 */
export function toHevc(webm, mp4, marks = []) {
  const use = encoder();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "yanshu-e2e-video-"));
  try {
    const source = probe(webm);
    const length = source.duration * 1000 || Math.max(...marks.map((mark) => mark.until ?? 0), 1000);
    // A phone's recording is as small as its screen: doubled, so that the page and the caption can be read.
    const enlarge = source.width && source.width < 700 ? ["scale=iw*2:ih*2:flags=lanczos"] : [];
    const meta = [";FFMETADATA1"];
    const filters = [];
    // Under a plain name: the filter syntax has its own meaning for spaces and colons in a path.
    let font = "";
    if (use.captions && use.font) {
      fs.copyFileSync(use.font.file, path.join(work, "font"));
      font = `fontfile=${path.join(work, "font")}:`;
    }
    marks.forEach((mark, index) => {
      const end = Math.min(marks[index + 1]?.at ?? length, length);
      if (end <= mark.at) return;
      meta.push("[CHAPTER]", "TIMEBASE=1/1000", `START=${Math.round(mark.at)}`, `END=${Math.round(end)}`, `title=${oneLine(`${mark.id} ${mark.name}`).replace(/([=;#\\])/g, "\\$1")}`);
      if (!use.captions) return;
      const file = path.join(work, `caption${index}.txt`);
      const caption = oneLine(`${mark.pass ? "PASS" : "FAIL"}  ${mark.id}  ${mark.name}`);
      fs.writeFileSync(file, use.font?.wide ? caption : latin(caption));
      filters.push(
        `drawtext=${font}textfile=${file}:x=12:y=h-${STRIP}+(${STRIP}-text_h)/2:fontsize=min(18\\,w/46):fontcolor=${mark.pass ? "white" : "0xffb4a2"}:enable='gte(t\\,${seconds(mark.at)})*lt(t\\,${seconds(end)})'`,
      );
    });
    const metaFile = path.join(work, "chapters.txt");
    fs.writeFileSync(metaFile, `${meta.join("\n")}\n`);
    const picture = [...enlarge, ...(use.captions ? [`pad=iw:ih+${STRIP}:0:0:color=0x14213d`, ...filters] : [])].join(",") || "null";
    const args = ["-nostdin", "-y", "-loglevel", "error", "-i", webm, "-i", metaFile, "-map", "0:v:0", "-map_metadata", "1", "-map_chapters", "1"];
    args.push("-vf", picture, "-c:v", use.name, ...use.quality, "-tag:v", "hvc1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4);
    execFileSync(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
    return check(mp4);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export function probe(file) {
  const out = execFileSync(
    FFPROBE,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,codec_tag_string,width,height,pix_fmt,nb_frames:format=duration", "-show_chapters", "-of", "json", file],
    { encoding: "utf8" },
  );
  const data = JSON.parse(out);
  const stream = data.streams?.[0] ?? {};
  return {
    codec: stream.codec_name ?? null,
    tag: stream.codec_tag_string ?? null,
    width: stream.width ?? 0,
    height: stream.height ?? 0,
    frames: Number(stream.nb_frames ?? 0),
    duration: Number(data.format?.duration ?? 0),
    chapters: (data.chapters ?? []).length,
  };
}

/** The contract's check: codec hevc, tag hvc1, and something to see. Throws otherwise. */
export function check(mp4) {
  const facts = probe(mp4);
  if (facts.codec !== "hevc" || facts.tag !== "hvc1") throw new Error(`${path.basename(mp4)} is ${facts.codec}/${facts.tag}, not hevc/hvc1`);
  if (!(facts.duration > 0) || !(facts.width > 0)) throw new Error(`${path.basename(mp4)} has no picture (${facts.duration} s, ${facts.width}x${facts.height})`);
  return facts;
}
