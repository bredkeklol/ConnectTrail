import type { RoutePoint } from "./route-types";

export type SocialPosterInput = {
  format: "story" | "post";
  language: "tr" | "en";
  event: {
    name: string;
    date: string;
    rawDate: string;
    time: string;
    point: string;
    feeAmount?: number;
    durationMinutes?: number;
    routeDistanceKm?: number;
    routePoints?: RoutePoint[];
  };
  club: { name: string; description?: string; province?: string; district?: string };
  photoUrls: string[];
  logoUrl?: string;
};

type Rect = { x: number; y: number; w: number; h: number };
type PhotoSlot = Rect & { rot: number };

const FONT_TITLE = 'Impact, "Arial Narrow", "Arial Black", Arial, sans-serif';
const FONT_BODY = "Arial, sans-serif";
const CREAM = "#f7f3e4";
const CARD = "#f6f1e1";
const INK = "#1e4431";
const ORANGE = "#e6803d";
const TERRACOTTA = "#b35f2c";

const layoutFor = (story: boolean) => story ? {
  width: 1080,
  height: 1920,
  badge: { y: 24, h: 132 },
  title: { x: 48, y: 166, maxW: 590, maxH: 260, maxSize: 108, minSize: 56, maxLines: 3 },
  subtitle: { x: 48, size: 58, gap: 36 },
  photoSlots: [
    { x: 678, y: 124, w: 338, h: 310, rot: 0.052 },
    { x: 428, y: 548, w: 576, h: 420, rot: -0.038 },
  ] as PhotoSlot[],
  singlePhoto: { x: 534, y: 192, w: 486, h: 408, rot: -0.032 } as PhotoSlot,
  frame: 16,
  panel: { x: 42, y: 1068, w: 994, h: 604, r: 32 } as Rect & { r: number },
  info: { x: 72, centerY: 1134, gap: 106, icon: 72, labelSize: 23, valueSize: 40, valueMin: 24, textX: 158, rowRight: 494 },
  map: { x: 526, y: 1000, w: 510, h: 672, r: 26 } as Rect & { r: number },
  footer: { y: 1732, h: 188, line1: 28, line2: 23 },
} : {
  width: 1080,
  height: 1350,
  badge: { y: 18, h: 110 },
  title: { x: 42, y: 92, maxW: 570, maxH: 190, maxSize: 86, minSize: 44, maxLines: 3 },
  subtitle: { x: 42, size: 44, gap: 26 },
  photoSlots: [
    { x: 694, y: 56, w: 306, h: 258, rot: 0.052 },
    { x: 520, y: 312, w: 466, h: 352, rot: -0.038 },
  ] as PhotoSlot[],
  singlePhoto: { x: 596, y: 120, w: 392, h: 330, rot: -0.032 } as PhotoSlot,
  frame: 13,
  panel: { x: 34, y: 778, w: 1012, h: 424, r: 26 } as Rect & { r: number },
  info: { x: 56, centerY: 824, gap: 76, icon: 52, labelSize: 16, valueSize: 28, valueMin: 17, textX: 124, rowRight: 552 },
  map: { x: 576, y: 726, w: 470, h: 480, r: 24 } as Rect & { r: number },
  footer: { y: 1236, h: 114, line1: 20, line2: 16 },
};

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function loadImage(src: string, crossOrigin = true) {
  const { promise, resolve, reject } = Promise.withResolvers<HTMLImageElement>();
  const image = new Image();
  if (crossOrigin) image.crossOrigin = "anonymous";
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error("image"));
  image.src = src;
  return promise;
}

function drawCover(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / image.width, h / image.height);
  const dw = image.width * scale, dh = image.height * scale;
  ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const trial = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(trial).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = trial;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fitSingleLine(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxSize: number, minSize: number, font: (size: number) => string) {
  let size = maxSize;
  ctx.font = font(size);
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = font(size);
  }
  let output = text;
  if (ctx.measureText(output).width > maxWidth) {
    let end = output.length;
    while (end > 1 && ctx.measureText(`${output.slice(0, end)}…`).width > maxWidth) end -= 1;
    output = `${output.slice(0, end).trimEnd()}…`;
  }
  return { size, text: output };
}

function drawBackground(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#316f4a");
  gradient.addColorStop(.55, "#2b6643");
  gradient.addColorStop(1, "#245b3b");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.fillStyle = "rgba(255,255,255,.035)";
  for (let band = 0; band < 3; band += 1) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    const offset = band * 32;
    for (let y = 0; y <= height; y += 28) ctx.lineTo(offset + Math.sin(y / 145 + band) * 26, y);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();
  }
  for (let band = 0; band < 3; band += 1) {
    ctx.beginPath();
    ctx.moveTo(width, 0);
    const offset = band * 34;
    for (let y = 0; y <= height; y += 28) ctx.lineTo(width - offset - Math.sin(y / 160 + band) * 28, y);
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  drawContours(ctx, 72, 540, 11, 52, .4, "rgba(202,230,207,.16)", 2.2, 1.45);
  drawContours(ctx, 1010, 230, 8, 44, 1.8, "rgba(202,230,207,.11)", 2, 1.2);
  drawContours(ctx, 40, 1180, 11, 50, 2.6, "rgba(202,230,207,.14)", 2.2, 1.35);
  drawContours(ctx, 1040, 1330, 9, 46, .9, "rgba(202,230,207,.12)", 2.1, 1.3);
  drawContours(ctx, 110, 1790, 8, 42, 1.4, "rgba(202,230,207,.1)", 2, 1.3);
  ctx.restore();
}

function drawContours(ctx: CanvasRenderingContext2D, cx: number, cy: number, rings: number, step: number, phase: number, color: string, lineWidth: number, stretchX: number) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  for (let ring = 1; ring <= rings; ring += 1) {
    ctx.beginPath();
    for (let i = 0; i <= 72; i += 1) {
      const angle = i / 72 * Math.PI * 2;
      const wobble = 1 + .13 * Math.sin(angle * 3 + phase) + .07 * Math.sin(angle * 5 + phase * 2.4);
      const radius = ring * step * wobble;
      const x = cx + Math.cos(angle) * radius * stretchX;
      const y = cy + Math.sin(angle) * radius * .85;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

function drawHiker(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(2.4, size * .075);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.arc(size * .08, -size * .4, size * .13, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(size * .02, -size * .25);
  ctx.lineTo(-size * .07, size * .05);
  ctx.stroke();
  ctx.strokeRect(-size * .34, -size * .25, size * .21, size * .34);
  ctx.beginPath();
  ctx.moveTo(-size * .02, -size * .16);
  ctx.lineTo(size * .22, size * .03);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-size * .07, size * .05);
  ctx.lineTo(-size * .27, size * .42);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-size * .07, size * .05);
  ctx.lineTo(size * .15, size * .24);
  ctx.lineTo(size * .18, size * .46);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(size * .22, size * .03);
  ctx.lineTo(size * .32, size * .42);
  ctx.stroke();
  ctx.restore();
}

function drawInfoIcon(ctx: CanvasRenderingContext2D, name: "calendar" | "ruler" | "clock" | "tag" | "pin", cx: number, cy: number, size: number, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(2.5, size * .075);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const s = size;
  if (name === "calendar") {
    ctx.beginPath();
    ctx.roundRect(-s * .34, -s * .27, s * .68, s * .6, s * .09);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-s * .34, -s * .08);
    ctx.lineTo(s * .34, -s * .08);
    ctx.moveTo(-s * .16, -s * .38);
    ctx.lineTo(-s * .16, -s * .24);
    ctx.moveTo(s * .16, -s * .38);
    ctx.lineTo(s * .16, -s * .24);
    ctx.stroke();
    for (const row of [0, 1]) for (const column of [-1, 0, 1]) {
      ctx.beginPath();
      ctx.arc(column * s * .17, s * .06 + row * s * .15, s * .045, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (name === "ruler") {
    ctx.save();
    ctx.rotate(-.78);
    ctx.beginPath();
    ctx.roundRect(-s * .4, -s * .15, s * .8, s * .3, s * .05);
    ctx.stroke();
    for (let index = -3; index <= 3; index += 1) {
      const x = index * s * .1;
      ctx.beginPath();
      ctx.moveTo(x, -s * .15);
      ctx.lineTo(x, -s * .05);
      ctx.moveTo(x, s * .15);
      ctx.lineTo(x, s * .05);
      ctx.stroke();
    }
    ctx.restore();
  } else if (name === "clock") {
    ctx.beginPath();
    ctx.arc(0, 0, s * .34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -s * .21);
    ctx.lineTo(0, 0);
    ctx.lineTo(s * .17, s * .09);
    ctx.stroke();
  } else if (name === "tag") {
    ctx.save();
    ctx.rotate(-.65);
    ctx.beginPath();
    ctx.moveTo(-s * .3, -s * .21);
    ctx.lineTo(s * .1, -s * .21);
    ctx.lineTo(s * .36, 0);
    ctx.lineTo(s * .1, s * .21);
    ctx.lineTo(-s * .3, s * .21);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-s * .18, 0, s * .05, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.moveTo(0, s * .4);
    ctx.bezierCurveTo(-s * .34, s * .1, -s * .4, -s * .4, 0, -s * .4);
    ctx.bezierCurveTo(s * .4, -s * .4, s * .34, s * .1, 0, s * .4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -s * .12, s * .11, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawClubBadge(ctx: CanvasRenderingContext2D, layout: ReturnType<typeof layoutFor>, clubName: string, logo: HTMLImageElement | null, locale: string) {
  const badgeHeight = layout.badge.h;
  const y = layout.badge.y;
  const cy = y + badgeHeight / 2;
  const logoX = badgeHeight * .49;
  const logoRadius = badgeHeight * .34;
  const textX = logoX + logoRadius + 22;
  const upperName = clubName.trim().toLocaleUpperCase(locale as "tr-TR" | "en-US") || "CONNECTTRAIL";
  const font = (size: number) => `900 ${size}px "Arial Black", Arial, sans-serif`;
  const fitted = fitSingleLine(ctx, upperName, 300, badgeHeight * .32, 20, font);
  const badgeW = Math.min(478, textX + ctx.measureText(fitted.text).width + 26);
  ctx.save();
  ctx.shadowColor = "rgba(8,28,18,.35)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  rounded(ctx, -22, y, badgeW + 22, badgeHeight, 28, CREAM);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(logoX, cy, logoRadius, 0, Math.PI * 2);
  ctx.clip();
  if (logo) {
    drawCover(ctx, logo, logoX - logoRadius, cy - logoRadius, logoRadius * 2, logoRadius * 2);
  } else {
    ctx.fillStyle = "#1c3b2c";
    ctx.fillRect(logoX - logoRadius, cy - logoRadius, logoRadius * 2, logoRadius * 2);
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = Math.max(2.5, logoRadius * .09);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(logoX - logoRadius * .62, cy + logoRadius * .36);
    ctx.lineTo(logoX - logoRadius * .14, cy - logoRadius * .3);
    ctx.lineTo(logoX + logoRadius * .06, cy + logoRadius * .04);
    ctx.lineTo(logoX + logoRadius * .28, cy - logoRadius * .16);
    ctx.lineTo(logoX + logoRadius * .66, cy + logoRadius * .36);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(logoX + logoRadius * .32, cy - logoRadius * .42, logoRadius * .11, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
  ctx.save();
  ctx.fillStyle = INK;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = font(fitted.size);
  ctx.fillText(fitted.text, textX, cy + 2, badgeW - textX - 20);
  ctx.restore();
}

function drawHeadline(ctx: CanvasRenderingContext2D, layout: ReturnType<typeof layoutFor>, name: string, language: "tr" | "en", locale: string) {
  const upper = name.trim().toLocaleUpperCase(locale as "tr-TR" | "en-US");
  const font = (size: number) => `900 ${size}px ${FONT_TITLE}`;
  let titleSize = layout.title.maxSize;
  let titleLines: string[] = [];
  for (; titleSize >= layout.title.minSize; titleSize -= 2) {
    ctx.font = font(titleSize);
    titleLines = wrapLines(ctx, upper, layout.title.maxW);
    const fitsWidth = titleLines.every(line => ctx.measureText(line).width <= layout.title.maxW);
    if (titleLines.length <= layout.title.maxLines && fitsWidth && titleLines.length * titleSize * .94 <= layout.title.maxH) break;
  }
  if (titleSize < layout.title.minSize) {
    titleSize = layout.title.minSize;
    ctx.font = font(titleSize);
    titleLines = wrapLines(ctx, upper, layout.title.maxW).slice(0, layout.title.maxLines);
  }
  const lineHeight = titleSize * .94;
  const { x, y } = layout.title;
  ctx.save();
  ctx.font = font(titleSize);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  ctx.shadowColor = "rgba(8,27,17,.38)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  ctx.strokeStyle = "#1d4a33";
  ctx.lineWidth = Math.max(5, titleSize * .075);
  titleLines.forEach((line, index) => ctx.strokeText(line, x, y + index * lineHeight));
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = "#f9f6e8";
  titleLines.forEach((line, index) => ctx.fillText(line, x, y + index * lineHeight));
  ctx.restore();

  const subtitleY = y + titleLines.length * lineHeight + layout.subtitle.gap;
  const activity = language === "en" ? "HIKING" : "DOĞA YÜRÜYÜŞÜ";
  const subtitleSize = layout.subtitle.size;
  ctx.save();
  ctx.font = `900 ${subtitleSize}px ${FONT_TITLE}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = ORANGE;
  ctx.shadowColor = "rgba(10,30,20,.28)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 2;
  ctx.fillText(activity, layout.subtitle.x, subtitleY);
  const textWidth = ctx.measureText(activity).width;
  ctx.shadowColor = "transparent";
  const iconSize = subtitleSize * .86;
  drawHiker(ctx, layout.subtitle.x + textWidth + iconSize * .72, subtitleY + subtitleSize * .52, iconSize, ORANGE);
  const lineY = subtitleY + subtitleSize + 13;
  const startX = layout.subtitle.x + 4;
  const endX = Math.min(layout.width - 80, layout.subtitle.x + textWidth + iconSize * 1.35 + 72);
  ctx.strokeStyle = ORANGE;
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(startX, lineY + 4);
  ctx.quadraticCurveTo((startX + endX) / 2, lineY - 5, endX, lineY + 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(endX - 16, lineY - 9);
  ctx.lineTo(endX + 2, lineY + 2);
  ctx.lineTo(endX - 17, lineY + 13);
  ctx.stroke();
  ctx.restore();
}

function drawPhoto(ctx: CanvasRenderingContext2D, image: HTMLImageElement, slot: PhotoSlot, frame: number) {
  ctx.save();
  ctx.translate(slot.x + slot.w / 2, slot.y + slot.h / 2);
  ctx.rotate(slot.rot);
  const outerW = slot.w + frame * 2, outerH = slot.h + frame * 2;
  ctx.shadowColor = "rgba(8,30,18,.45)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = "#fcf9ef";
  ctx.beginPath();
  ctx.roundRect(-outerW / 2, -outerH / 2, outerW, outerH, 9);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = "rgba(45,62,47,.16)";
  ctx.lineWidth = 2;
  ctx.strokeRect(-outerW / 2, -outerH / 2, outerW, outerH);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(-slot.w / 2, -slot.h / 2, slot.w, slot.h, 3);
  ctx.clip();
  drawCover(ctx, image, -slot.w / 2, -slot.h / 2, slot.w, slot.h);
  ctx.restore();
  ctx.strokeStyle = "rgba(30,52,37,.22)";
  ctx.lineWidth = 2;
  ctx.strokeRect(-slot.w / 2, -slot.h / 2, slot.w, slot.h);
  ctx.restore();
}

function worldPoint(lat: number, lon: number, zoom: number) {
  const scale = 256 * 2 ** zoom;
  const sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180);
  return { x: (lon + 180) / 360 * scale, y: (.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
}

function formatDate(event: SocialPosterInput["event"], locale: string) {
  if (event.rawDate) {
    const parsed = new Date(`${event.rawDate}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(parsed);
  }
  return event.date || "—";
}

function detailsFor(input: SocialPosterInput, locale: string) {
  const { event, language } = input;
  const en = language === "en";
  const duration = event.durationMinutes || 0;
  const durationText = duration > 0
    ? (en ? `${Math.floor(duration / 60)} HR${duration % 60 ? ` ${duration % 60} MIN` : ""}` : `${Math.floor(duration / 60)} SA${duration % 60 ? ` ${duration % 60} DK` : ""}`)
    : "—";
  const distanceText = event.routeDistanceKm ? `${event.routeDistanceKm.toLocaleString(locale, { maximumFractionDigits: 1 })} KM` : "—";
  const feeText = event.feeAmount ? (en ? `${event.feeAmount.toLocaleString(locale)} TRY` : `${event.feeAmount.toLocaleString(locale)} ₺`) : (en ? "FREE" : "ÜCRETSİZ");
  const meeting = [event.time, event.point].filter(Boolean).join(" · ") || "—";
  return [
    { icon: "calendar" as const, label: en ? "DATE" : "TARİH", value: formatDate(event, locale) },
    { icon: "ruler" as const, label: en ? "DISTANCE" : "MESAFE", value: distanceText },
    { icon: "clock" as const, label: en ? "DURATION" : "SÜRE", value: durationText },
    { icon: "tag" as const, label: en ? "FEE" : "ÜCRET", value: feeText },
    { icon: "pin" as const, label: en ? "MEETING" : "BULUŞMA", value: meeting },
  ];
}

function drawDetailsPanel(ctx: CanvasRenderingContext2D, layout: ReturnType<typeof layoutFor>, input: SocialPosterInput, locale: string) {
  const panel = layout.panel;
  ctx.save();
  ctx.shadowColor = "rgba(7,28,18,.35)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 16;
  rounded(ctx, panel.x, panel.y, panel.w, panel.h, panel.r, CARD);
  ctx.restore();
  const { info } = layout;
  const details = detailsFor(input, locale);
  details.forEach((row, index) => {
    const center = info.centerY + index * info.gap;
    const iconX = info.x;
    const iconY = center - info.icon / 2;
    rounded(ctx, iconX, iconY, info.icon, info.icon, info.icon * .22, "#244b36");
    drawInfoIcon(ctx, row.icon, iconX + info.icon / 2, center, info.icon * .58, CREAM);
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = INK;
    ctx.font = `800 ${info.labelSize}px ${FONT_BODY}`;
    ctx.fillText(row.label, info.textX, center - info.valueSize * .44);
    const maxWidth = info.rowRight - info.textX;
    const fitted = fitSingleLine(ctx, row.value, maxWidth, info.valueSize, info.valueMin, size => `900 ${size}px ${FONT_BODY}`);
    ctx.fillStyle = TERRACOTTA;
    ctx.font = `900 ${fitted.size}px ${FONT_BODY}`;
    ctx.fillText(fitted.text, info.textX, center + info.valueSize * .3);
    ctx.restore();
    if (index < details.length - 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(112,108,91,.42)";
      ctx.lineWidth = 2;
      ctx.setLineDash([9, 7]);
      ctx.beginPath();
      ctx.moveTo(iconX, center + info.gap / 2);
      ctx.lineTo(info.rowRight, center + info.gap / 2);
      ctx.stroke();
      ctx.restore();
    }
  });
}

async function drawRouteMap(ctx: CanvasRenderingContext2D, layout: ReturnType<typeof layoutFor>, input: SocialPosterInput) {
  const map = layout.map;
  const inner: Rect & { r: number } = { x: map.x + 12, y: map.y + 12, w: map.w - 24, h: map.h - 50, r: map.r - 8 };
  ctx.save();
  ctx.shadowColor = "rgba(7,28,18,.4)";
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 14;
  rounded(ctx, map.x, map.y, map.w, map.h, map.r, "#fbf7e8");
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(inner.x, inner.y, inner.w, inner.h, inner.r);
  ctx.clip();
  ctx.fillStyle = "#f0eee1";
  ctx.fillRect(inner.x, inner.y, inner.w, inner.h);
  ctx.fillStyle = "rgba(188,213,181,.55)";
  ctx.beginPath();
  ctx.ellipse(inner.x + inner.w * .82, inner.y + inner.h * .78, inner.w * .32, inner.h * .26, -.32, 0, Math.PI * 2);
  ctx.fill();
  drawContours(ctx, inner.x + inner.w * .24, inner.y + inner.h * .32, 6, 34, .4, "rgba(145,129,101,.34)", 1.5, 1.25);
  drawContours(ctx, inner.x + inner.w * .68, inner.y + inner.h * .56, 5, 40, 2.2, "rgba(145,129,101,.25)", 1.4, 1.2);
  ctx.strokeStyle = "rgba(145,129,101,.22)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(inner.x, inner.y + inner.h * .7);
  ctx.quadraticCurveTo(inner.x + inner.w * .38, inner.y + inner.h * .63, inner.x + inner.w, inner.y + inner.h * .85);
  ctx.stroke();

  const routePoints = (input.event.routePoints || []).filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lon));
  const scale = map.w / 510;
  if (routePoints.length > 1) {
    const lats = routePoints.map(point => point.lat), lons = routePoints.map(point => point.lon);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const centerLat = (minLat + maxLat) / 2, centerLon = (minLon + maxLon) / 2;
    const availW = inner.w * .68, availH = inner.h * .55;
    let zoom = 17;
    for (; zoom > 2; zoom -= 1) {
      const a = worldPoint(maxLat, minLon, zoom), b = worldPoint(minLat, maxLon, zoom);
      if (Math.abs(b.x - a.x) <= availW && Math.abs(b.y - a.y) <= availH) break;
    }
    const center = worldPoint(centerLat, centerLon, zoom);
    const cx = inner.x + inner.w * .39, cy = inner.y + inner.h * .6;
    const worldLeft = center.x + (inner.x - cx), worldRight = center.x + (inner.x + inner.w - cx);
    const worldTop = center.y + (inner.y - cy), worldBottom = center.y + (inner.y + inner.h - cy);
    const tileCount = 2 ** zoom;
    const tiles: Promise<{ image: HTMLImageElement; x: number; y: number } | null>[] = [];
    for (let ty = Math.floor(worldTop / 256); ty <= Math.floor(worldBottom / 256); ty += 1) {
      if (ty < 0 || ty >= tileCount) continue;
      for (let tx = Math.floor(worldLeft / 256); tx <= Math.floor(worldRight / 256); tx += 1) {
        const wrapped = ((tx % tileCount) + tileCount) % tileCount;
        tiles.push(loadImage(`https://tile.openstreetmap.org/${zoom}/${wrapped}/${ty}.png`).then(image => ({ image, x: tx, y: ty })).catch(() => null));
      }
    }
    const loaded = await Promise.all(tiles);
    loaded.forEach(tile => {
      if (!tile) return;
      ctx.drawImage(tile.image, cx + tile.x * 256 - center.x, cy + tile.y * 256 - center.y, 256, 256);
    });
    ctx.fillStyle = "rgba(247,244,232,.46)";
    ctx.fillRect(inner.x, inner.y, inner.w, inner.h);
    const projected = routePoints.map(point => {
      const world = worldPoint(point.lat, point.lon, zoom);
      return { x: cx + world.x - center.x, y: cy + world.y - center.y };
    });
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    projected.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.lineWidth = 11 * scale;
    ctx.stroke();
    ctx.strokeStyle = "#e36f2f";
    ctx.lineWidth = 7 * scale;
    ctx.stroke();
    ctx.restore();
    [projected[0], projected[projected.length - 1]].forEach((point, index) => {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 11 * scale, 0, Math.PI * 2);
      ctx.fillStyle = index ? "#d94736" : "#1a7b55";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 3 * scale;
      ctx.stroke();
    });
    const start = projected[0];
    const labelX = Math.max(inner.x + 70, Math.min(inner.x + inner.w - 70, start.x));
    const labelBelow = start.y + 48 * scale < inner.y + inner.h - 12;
    const labelY = labelBelow ? start.y + 25 * scale : start.y - 52 * scale;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(250,247,236,.92)";
    ctx.lineWidth = 4;
    ctx.fillStyle = "#204633";
    ctx.font = `800 ${17 * scale}px ${FONT_BODY}`;
    const meeting = input.language === "en" ? "Meet-up" : "Buluşma";
    ctx.strokeText(meeting, labelX, labelY);
    ctx.fillText(meeting, labelX, labelY);
    if (input.event.point) {
      const place = fitSingleLine(ctx, input.event.point, 190 * scale, 14 * scale, 10 * scale, size => `700 ${size}px ${FONT_BODY}`);
      ctx.font = `700 ${place.size}px ${FONT_BODY}`;
      ctx.strokeText(place.text, labelX, labelY + 20 * scale);
      ctx.fillText(place.text, labelX, labelY + 20 * scale);
    }
    ctx.restore();
  }

  const titleX = inner.x + inner.w - 14;
  const titleMaxW = inner.w * .43;
  ctx.save();
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillStyle = INK;
  ctx.shadowColor = "rgba(250,247,236,.9)";
  ctx.shadowBlur = 6;
  ctx.font = `800 ${22 * scale}px ${FONT_BODY}`;
  const mapTitle = wrapLines(ctx, input.event.name.trim(), titleMaxW).slice(0, 2);
  mapTitle.forEach((line, index) => ctx.fillText(line, titleX, inner.y + 22 + index * 25 * scale));
  const activityY = inner.y + 22 + mapTitle.length * 25 * scale + 4;
  ctx.fillStyle = "#a45a2b";
  ctx.font = `800 ${13 * scale}px ${FONT_BODY}`;
  ctx.fillText(input.language === "en" ? "HIKING" : "DOĞA YÜRÜYÜŞÜ", titleX, activityY);
  ctx.restore();
  if (routePoints.length <= 1) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(32,70,51,.68)";
    ctx.font = `700 ${16 * scale}px ${FONT_BODY}`;
    ctx.fillText(input.language === "en" ? "No route data" : "Rota bilgisi yok", inner.x + inner.w / 2, inner.y + inner.h * .64);
    ctx.restore();
  }
  drawHiker(ctx, inner.x + inner.w * .78, inner.y + inner.h * .76, 34 * scale, "#2a563f");
  drawHiker(ctx, inner.x + inner.w * .89, inner.y + inner.h * .62, 25 * scale, "#3d6a4e");
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#c7a56c";
  ctx.lineWidth = 3;
  ctx.setLineDash([11, 8]);
  ctx.beginPath();
  ctx.roundRect(map.x + 2, map.y + 2, map.w - 4, map.h - 4, map.r);
  ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.fillStyle = "#596a5b";
  ctx.font = `500 ${12 * scale}px ${FONT_BODY}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("© OpenStreetMap", map.x + map.w / 2, map.y + map.h - 21);
  ctx.restore();
}

function drawFooter(ctx: CanvasRenderingContext2D, layout: ReturnType<typeof layoutFor>, input: SocialPosterInput, locale: string) {
  const footer = layout.footer;
  ctx.fillStyle = CARD;
  ctx.fillRect(0, footer.y, layout.width, footer.h);
  const en = input.language === "en";
  const name = (input.club.name || "ConnectTrail").trim();
  const province = (input.club.province || "").trim();
  const fullName = province && !name.toLocaleLowerCase(locale).includes(province.toLocaleLowerCase(locale)) ? `${name} · ${province}` : name;
  const fitLine = (text: string, maxSize: number, weight: number) => fitSingleLine(ctx, text, layout.width - 90, maxSize, Math.max(12, maxSize - 12), size => `${weight} ${size}px ${FONT_BODY}`);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const first = fitLine(fullName.toLocaleUpperCase(locale as "tr-TR" | "en-US"), footer.line1, 800);
  ctx.fillStyle = INK;
  ctx.font = `800 ${first.size}px ${FONT_BODY}`;
  ctx.fillText(first.text, layout.width / 2, footer.y + footer.h * .34);
  const description = (input.club.description || "").replace(/\s+/g, " ").trim();
  const tagline = description || (en ? "Step by Step in Nature · Contact Us for Info & Registration" : "Doğada Adım Adım · Bilgi ve Kayıt İçin İletişime Geçiniz");
  const second = fitLine(tagline, footer.line2, 600);
  ctx.fillStyle = "#2d493a";
  ctx.font = `600 ${second.size}px ${FONT_BODY}`;
  ctx.fillText(second.text, layout.width / 2, footer.y + footer.h * .69);
  ctx.restore();
}

export async function createSocialPoster(input: SocialPosterInput) {
  const story = input.format === "story";
  const layout = layoutFor(story);
  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  const locale = input.language === "en" ? "en-US" : "tr-TR";
  drawBackground(ctx, layout.width, layout.height);

  const [photos, logo] = await Promise.all([
    Promise.all(input.photoUrls.slice(0, 2).map(url => loadImage(url).catch(() => null))),
    input.logoUrl ? loadImage(input.logoUrl).catch(() => null) : Promise.resolve(null),
  ]);
  const loadedPhotos = photos.filter((image): image is HTMLImageElement => Boolean(image));
  if (loadedPhotos.length >= 2) {
    loadedPhotos.forEach((image, index) => drawPhoto(ctx, image, layout.photoSlots[index], layout.frame));
  } else if (loadedPhotos.length === 1) {
    drawPhoto(ctx, loadedPhotos[0], layout.singlePhoto, layout.frame);
  }

  drawClubBadge(ctx, layout, input.club.name, logo, locale);
  drawHeadline(ctx, layout, input.event.name, input.language, locale);
  drawDetailsPanel(ctx, layout, input, locale);
  await drawRouteMap(ctx, layout, input);
  drawFooter(ctx, layout, input, locale);
  return canvas.toDataURL("image/jpeg", .94);
}
