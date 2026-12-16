// Configuratore fotovoltaico (app esterna).
// TODO: passaggio automatico della Partita IVA, in attesa di indicazioni.
export const ANALISI_URL = 'https://solar-mg-calc.vercel.app/';

export function analisiEnergeticaUrl(): string {
  return ANALISI_URL;
}
