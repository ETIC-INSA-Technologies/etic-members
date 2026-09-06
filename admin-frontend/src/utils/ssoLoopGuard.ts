/**
 * Garde anti-boucle du va-et-vient SSO (`/authorize` ↔ satellite).
 *
 * `/authorize` mine un code puis remet le navigateur au satellite. Si celui-ci n'arrive pas à
 * ouvrir la session et nous renvoie ici — `/api` non routé vers son backend, cookie de session
 * refusé, échange de code cassé — le va-et-vient repart indéfiniment. Chaque tour frappe
 * `POST /auth/sso/authorize`, émet un code et une entrée d'audit, et comme le passage par le
 * satellite est instantané, l'écran reste en apparence figé sur « Vérification… » : la panne est
 * chez le satellite, mais tout ce qu'on en voit est une page d'ETIC Members qui ne finit pas.
 *
 * Quelques passages en quelques secondes ne sont jamais une navigation humaine : on s'arrête et
 * on nomme le coupable plutôt que de faire tourner le navigateur en rond en silence.
 *
 * Le compteur vit en `sessionStorage` : la boucle se déroule dans un seul onglet, et il survit
 * aux rechargements de page qu'elle enchaîne — la mémoire du module, elle, repart à zéro à
 * chaque tour.
 */

const STORAGE_KEY = "etic_sso_attempts";

/** Au-delà, deux passages ne sont plus le même va-et-vient. */
const WINDOW_MS = 10_000;

/** Nombre de passages dans la fenêtre à partir duquel on refuse de rediriger. */
const MAX_ATTEMPTS = 3;

interface Attempts {
  /** Application visée : changer de satellite repart d'un compteur neuf. */
  app: string;
  /** Horodatage du premier passage de la série. */
  since: number;
  count: number;
}

function read(): Attempts | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Attempts>;
    if (
      typeof parsed?.app !== "string" ||
      typeof parsed.since !== "number" ||
      typeof parsed.count !== "number"
    ) {
      return null;
    }
    return parsed as Attempts;
  } catch {
    // Stockage indisponible ou contenu illisible : on repart d'une série vide.
    return null;
  }
}

function write(attempts: Attempts): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(attempts));
  } catch {
    // Web Storage indisponible (navigation privée) : on renonce au garde-fou, pas au SSO.
  }
}

/**
 * Enregistre un passage par `/authorize` vers `appCode` et dit s'il faut **arrêter** la
 * redirection : vrai à partir du {@link MAX_ATTEMPTS}-ième passage dans la fenêtre.
 */
export function registerAuthorizeAttempt(appCode: string, now: number = Date.now()): boolean {
  const previous = read();
  const sameSeries =
    previous !== null && previous.app === appCode && now - previous.since < WINDOW_MS;
  const attempts: Attempts = sameSeries
    ? { ...previous, count: previous.count + 1 }
    : { app: appCode, since: now, count: 1 };
  write(attempts);
  return attempts.count >= MAX_ATTEMPTS;
}

/** Oublie la série en cours, pour que réessayer le lien juste après ne soit pas bloqué d'emblée. */
export function clearAuthorizeAttempts(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* rien à oublier ici */
  }
}
