import { describe, it, expect } from 'vitest';
import {
  OBJECTIVE_TARGET_BUDGET,
  OBJECTIVE_DEADLINE_DAYS,
  checkRescueObjective
} from '../src/gameplay/objective.js';

describe('Objetivo del Juego: Salvar la Finca Familiar', () => {
  it('inicializa en progreso con valores por defecto', () => {
    const res = checkRescueObjective({ budget: 55000, day: 1 });
    expect(res.status).toBe('in_progress');
    expect(res.target).toBe(OBJECTIVE_TARGET_BUDGET);
    expect(res.deadline).toBe(OBJECTIVE_DEADLINE_DAYS);
    expect(res.remainingDays).toBe(6);
    expect(res.neededBudget).toBe(OBJECTIVE_TARGET_BUDGET - 55000);
    expect(res.progress).toBeCloseTo(55000 / 150000, 2);
  });

  it('detecta victoria si se alcanza el presupuesto meta en o antes del Día 7', () => {
    const resEarly = checkRescueObjective({ budget: 155000, day: 5 });
    expect(resEarly.status).toBe('won');
    expect(resEarly.progress).toBe(1);

    const resDeadline = checkRescueObjective({ budget: 150000, day: 7 });
    expect(resDeadline.status).toBe('won');
  });

  it('detecta derrota si el día supera el límite sin haber pagado la deuda', () => {
    const resLate = checkRescueObjective({ budget: 120000, day: 8 });
    expect(resLate.status).toBe('lost');
    expect(resLate.remainingDays).toBe(0);
    expect(resLate.neededBudget).toBe(30000);
  });
});
