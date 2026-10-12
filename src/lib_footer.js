/* ===========================================================
 *  lib_footer.js —— 库拼接的最后一段：把公共 API 暴露到全局
 *  （SATS / WMM2025 在其之前定义，此处才能安全引用）
 * =========================================================== */
if (typeof window !== 'undefined') {
  window.SATLIB = {
    look: look, polAngle: polAngle, magDecl: magDecl, decYear: decYear, toMagAz: toMagAz,
    REGIONS: REGIONS, SATS: SATS, WMM2025: WMM2025, RE: RE, RG: RG, K: K
  };
}
