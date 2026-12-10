/**
 * Mobilink Driver · el texto que recibe el conductor por WhatsApp o SMS.
 *
 * Lógica pura. Minimización: el mensaje NO lleva matrícula, dirección, cliente
 * ni nada del expediente. Solo quién lo pide, para qué y el enlace. Si el
 * teléfono es de otra persona por error, lo único que se filtra es que «una
 * central de asistencia pide datos», no los datos de nadie.
 */

export const IDIOMAS = ["es", "ca", "en", "fr", "pt", "de", "it", "ro", "pl", "ar"] as const;
export type Idioma = (typeof IDIOMAS)[number];

/** Idiomas que el portal ya tiene traducidos por completo. El resto cae al inglés. */
export const IDIOMAS_ACTIVOS: readonly Idioma[] = ["es", "ca", "en", "fr", "pt"];

export function idiomaValido(v: unknown): Idioma {
  return typeof v === "string" && (IDIOMAS as readonly string[]).includes(v) ? (v as Idioma) : "es";
}

export const CANALES = ["whatsapp", "sms", "copiar"] as const;
export type Canal = (typeof CANALES)[number];

export function canalValido(v: unknown): Canal | null {
  return typeof v === "string" && (CANALES as readonly string[]).includes(v) ? (v as Canal) : null;
}

const PLANTILLA: Record<Idioma, (quien: string, url: string, horas: number) => string> = {
  es: (q, u, h) => `${q} necesita unos datos de tu asistencia en carretera. Rellénalos aquí (caduca en ${h} h): ${u}\nSolo cuando estés en un lugar seguro. Emergencias: 112.`,
  ca: (q, u, h) => `${q} necessita unes dades de la teva assistència en carretera. Omple-les aquí (caduca en ${h} h): ${u}\nNomés quan siguis en un lloc segur. Emergències: 112.`,
  en: (q, u, h) => `${q} needs some details about your roadside assistance. Fill them in here (expires in ${h} h): ${u}\nOnly when you are somewhere safe. Emergencies: 112.`,
  fr: (q, u, h) => `${q} a besoin de quelques informations sur votre assistance routière. Complétez-les ici (expire dans ${h} h) : ${u}\nUniquement lorsque vous êtes en sécurité. Urgences : 112.`,
  pt: (q, u, h) => `${q} precisa de alguns dados da sua assistência em estrada. Preencha-os aqui (expira em ${h} h): ${u}\nApenas quando estiver num local seguro. Emergências: 112.`,
  de: (q, u, h) => `${q} benötigt einige Angaben zu Ihrer Pannenhilfe. Bitte hier ausfüllen (gültig ${h} Std.): ${u}\nNur wenn Sie sich an einem sicheren Ort befinden. Notruf: 112.`,
  it: (q, u, h) => `${q} ha bisogno di alcuni dati sulla tua assistenza stradale. Compilali qui (scade tra ${h} h): ${u}\nSolo quando sei in un luogo sicuro. Emergenze: 112.`,
  ro: (q, u, h) => `${q} are nevoie de câteva date despre asistența rutieră. Completează-le aici (expiră în ${h} h): ${u}\nDoar când ești într-un loc sigur. Urgențe: 112.`,
  pl: (q, u, h) => `${q} potrzebuje kilku informacji o Twojej pomocy drogowej. Uzupełnij je tutaj (ważne ${h} h): ${u}\nTylko gdy jesteś w bezpiecznym miejscu. Numer alarmowy: 112.`,
  ar: (q, u, h) => `${q} بحاجة إلى بعض المعلومات عن المساعدة على الطريق. املأها هنا (تنتهي خلال ${h} ساعة): ${u}\nفقط عندما تكون في مكان آمن. الطوارئ: 112.`,
};

/** El enlace del portal: el token va en el fragmento, nunca en la ruta ni en la consulta. */
export function urlPortal(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/conductor#${token}`;
}

/**
 * Texto final. El mensaje libre del operador va DELANTE y recortado: es lo que
 * el conductor lee primero en la notificación, y no puede crecer sin fin
 * (un SMS de más de 10 segmentos ni siquiera se entrega).
 */
export function textoMensaje(opts: {
  idioma: Idioma;
  quien: string;
  url: string;
  horas: number;
  mensajeLibre?: string | null;
}): string {
  const quien = (opts.quien || "Mobilink").replace(/\s+/g, " ").trim().slice(0, 60);
  const libre = (opts.mensajeLibre ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const cuerpo = PLANTILLA[opts.idioma](quien, opts.url, opts.horas);
  return libre ? `${libre}\n\n${cuerpo}` : cuerpo;
}
