// Ren logik uden browser-afhængigheder, så den kan testes med node.

const FEM_MIN = 5 * 60_000;
const DOEGN = 24 * 60 * 60_000;

// Lydstyrke 0..1 ud fra AnalyserNode.getByteTimeDomainData (128 = stilhed).
export function lydNiveau(samples) {
  let sum = 0;
  for (const s of samples) sum += ((s - 128) / 128) ** 2;
  return samples.length ? Math.min(1, Math.sqrt(sum / samples.length)) : 0;
}

// Gø = mindst 30 % af det seneste vindue er over grænsen; et enkelt smæld tæller ikke.
export function erGoe(niveauer, graense) {
  if (!niveauer.length) return false;
  return niveauer.filter((n) => n > graense).length / niveauer.length >= 0.3;
}

// Bevægelse = andelen af pixels, der har ændret sig tydeligt, er over grænsen. Billeder er RGBA.
export function bevaegelse(forrige, nu, graense) {
  if (!forrige || forrige.length !== nu.length) return false;
  let aendret = 0;
  for (let i = 0; i < nu.length; i += 4) {
    if (Math.abs(nu[i] + nu[i + 1] + nu[i + 2] - forrige[i] - forrige[i + 1] - forrige[i + 2]) > 90) aendret++;
  }
  return aendret / (nu.length / 4) > graense;
}

export const maaSendeBesked = (sidst, nu) => nu - sidst >= FEM_MIN;

// Gø optages altid. Bevægelse højst hvert 3. minut, så et helt døgns klip holder sig under Supabases gratis 1 GB.
export const maaOptage = (type, sidstBevaegelse, nu) => type === 'goe' || nu - sidstBevaegelse >= 3 * 60_000;

export const erGammel = (iso, nu) => nu - Date.parse(iso) > DOEGN;

// Kolon er ikke sikkert i filnavne, så de erstattes med bindestreg.
export const klipNavn = (dato, type, ext) => `${dato.toISOString().replace(/:/g, '-')}_${type}.${ext}`;

export function laesKlipNavn(navn) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)_(goe|bevaegelse)\.\w+$/.exec(navn);
  return m ? { tid: `${m[1]}:${m[2]}:${m[3]}`, type: m[4] } : null;
}
