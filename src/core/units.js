// SI inside the core. Aviation units only at the display edge (instruments, HUD).
export const G = 9.80665;
export const MS_TO_KT = 1.943844;
export const KT_TO_MS = 1 / MS_TO_KT;
export const M_TO_FT = 3.280839;
export const FT_TO_M = 1 / M_TO_FT;
export const MS_TO_FPM = M_TO_FT * 60;
export const M_TO_NM = 1 / 1852;

/** International Standard Atmosphere (troposphere + lower stratosphere). h in metres MSL. */
export function atmosphere(h) {
  const T0 = 288.15, P0 = 101325, L = 0.0065, R = 287.05287;
  let T, p;
  if (h < 11000) {
    T = T0 - L * h;
    p = P0 * Math.pow(T / T0, 5.255877);
  } else {
    T = 216.65;
    p = 22632.06 * Math.exp(-0.000157688 * (h - 11000));
  }
  const rho = p / (R * T);
  return { T, p, rho, sigma: rho / 1.225 };
}
