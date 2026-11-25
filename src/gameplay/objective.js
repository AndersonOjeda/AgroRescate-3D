/**
 * Constantes y lógica del objetivo principal del juego:
 * "Salvar la Finca Familiar" (Opción 1).
 *
 * El jugador debe alcanzar el monto de la deuda ($150.000 COP)
 * en o antes del Día 7.
 */

export const OBJECTIVE_TARGET_BUDGET = 150000;
export const OBJECTIVE_DEADLINE_DAYS = 7;

/**
 * Evalúa el estado del objetivo de salvar la finca.
 * @param {object} state Estado devuelto por FarmSimulation.getState()
 * @returns {{
 *   status: 'in_progress' | 'won' | 'lost',
 *   current: number,
 *   target: number,
 *   day: number,
 *   deadline: number,
 *   progress: number,
 *   remainingDays: number,
 *   neededBudget: number,
 *   reason?: string
 * }}
 */
export function checkRescueObjective(state) {
  if (!state) {
    return {
      status: 'in_progress',
      current: 0,
      target: OBJECTIVE_TARGET_BUDGET,
      day: 1,
      deadline: OBJECTIVE_DEADLINE_DAYS,
      progress: 0,
      remainingDays: OBJECTIVE_DEADLINE_DAYS - 1,
      neededBudget: OBJECTIVE_TARGET_BUDGET
    };
  }

  const current = Math.round(Number(state.budget) || 0);
  const target = OBJECTIVE_TARGET_BUDGET;
  const day = Number(state.day) || 1;
  const deadline = OBJECTIVE_DEADLINE_DAYS;

  const progress = Math.max(0, Math.min(1, current / target));
  const remainingDays = Math.max(0, deadline - day);
  const neededBudget = Math.max(0, target - current);

  // 1. Condición de victoria: Alcanzar los fondos requeridos dentro del plazo
  if (current >= target && day <= deadline) {
    return {
      status: 'won',
      current,
      target,
      day,
      deadline,
      progress: 1,
      remainingDays,
      neededBudget: 0,
      reason: '¡Deuda cancelada! Has salvado la finca familiar antes del límite del banco.'
    };
  }

  // 2. Condición de derrota: Se superó el plazo sin alcanzar el presupuesto necesario
  if (day > deadline && current < target) {
    return {
      status: 'lost',
      current,
      target,
      day,
      deadline,
      progress,
      remainingDays: 0,
      neededBudget,
      reason: `Se venció el plazo de ${deadline} días. La deuda de $${target.toLocaleString('es-CO')} COP no pudo cubrirse a tiempo.`
    };
  }

  // 3. En progreso
  return {
    status: 'in_progress',
    current,
    target,
    day,
    deadline,
    progress,
    remainingDays,
    neededBudget
  };
}
