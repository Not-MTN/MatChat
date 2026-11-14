import sizes from "./splash-sizes.json";

/** Explicit physical dimensions are required for iOS standalone startup art. */
export const splashImages = sizes.flatMap(([width, height, ratio]) => {
  if (!width || !height || !ratio) return [];
  const media = `(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${ratio})`;
  return [
    { url: `/splash/${width * ratio}x${height * ratio}.png`, media: `${media} and (orientation: portrait)` },
    { url: `/splash/${height * ratio}x${width * ratio}.png`, media: `${media} and (orientation: landscape)` },
  ];
});
