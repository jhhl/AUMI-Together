// AUMI "rgb4" color quantization (ColorHelpers.m buildRGBCodeTables): each 8-bit channel is
// companded to 4 bits with a CIE-L*-like curve, so a color is a 12-bit code 0..4095.
// Keeping the same table makes old setups' colorMap strings track the same colors.

const CIE_K = 903.3;
function xyzICompand(v) {
  return v < 0.08 ? (16 * 100 * v) / CIE_K : 16 * ((v + 0.16) / 1.16) ** 3;
}

export const C8_TO_CODE = new Uint8Array(256);
export const CODE_TO_C8 = new Uint8Array(16);
(function build() {
  for (let i = 0; i < 256; i++) C8_TO_CODE[i] = Math.max(0, Math.min(15, Math.floor(0.5 + xyzICompand(i / 256))));
  let p = 0; let spanStart = 0; let r = 0;
  while (p < 256 && r < 16) {
    while (p < 256 && C8_TO_CODE[p] === r) p++;
    p--;
    CODE_TO_C8[r] = Math.floor(spanStart + (p - spanStart + 1) * (r / 16));
    p++; spanStart = p; r++;
  }
}());

export const rgbToCode = (r, g, b) => (C8_TO_CODE[r] << 8) | (C8_TO_CODE[g] << 4) | C8_TO_CODE[b];
export function codeToRgb(code) {
  return [CODE_TO_C8[(code >> 8) & 15], CODE_TO_C8[(code >> 4) & 15], CODE_TO_C8[code & 15]];
}
