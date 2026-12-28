// Pictures, videos, sounds and files as a person has them on the device, and what the page draws of them.
//
//   png(width, height)              a real PNG, blue above, gold below
//   given(name, bytes, mimeType)    what `setInputFiles` and a file chooser take
//   colour(canvas)                  the colour in the middle of the upper half of a drawn picture, null before
//   media(file)                     one of frontend/tests/media/: a video is two seconds blue and two seconds gold, a sound is a tone
//   playing(player)                 waits until its time runs
//   colourAt(video, seconds)        stops it, goes there: "blue" or "gold"
"use strict";

import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { expect } from "./harness.mjs";

export const BLUE = [29, 78, 216];

export function png(width = 640, height = 400) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const row = (rgb) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const rows = Array.from({ length: height }, (_, y) => row(y < height / 2 ? BLUE : [227, 195, 90]));
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

export const given = (name, bytes, mimeType = "application/octet-stream") => ({ name, mimeType, buffer: Buffer.from(bytes) });

export const colour = (canvas) =>
  canvas.evaluate((el) => (el.width < 2 ? null : [...el.getContext("2d").getImageData(Math.floor(el.width / 2), Math.floor(el.height / 4), 1, 1).data.slice(0, 3)]));

export const media = (file) => readFileSync(new URL(`../../../../../frontend/tests/media/${file}`, import.meta.url));

export const playing = (player) => expect.poll(() => player.evaluate((el) => !el.paused && el.currentTime > 0)).toBe(true);

export const colourAt = (video, seconds) =>
  video.evaluate(async (el, seconds) => {
    el.pause();
    await new Promise((done) => {
      el.addEventListener("seeked", done, { once: true });
      el.currentTime = seconds;
    });
    const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
    canvas.getContext("2d").drawImage(el, 0, 0, 1, 1);
    const [red, , blue] = canvas.getContext("2d").getImageData(0, 0, 1, 1).data;
    return red > blue ? "gold" : "blue";
  }, seconds);
