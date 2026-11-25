import { describe, it, expect } from 'vitest';
import { FarmSimulation } from '../src/simulation/farmSimulation.js';
import { WORK_START, WORK_END, isBedtime } from '../src/gameplay/workSchedule.js';

describe('Horario campesino', () => {
  it('comienza a las 07:00 y dormir en la casa rural avanza el día y restaura energía', () => {
    const s = new FarmSimulation();
    expect(s.timeOfDay).toBe(WORK_START);
    expect(s.getRestAvailability().canSleep).toBe(true);
    s.farmerEnergy = 20;
    const res = s.restAtFarmerHouse({ sleep: true });
    expect(res.success).toBe(true);
    expect(s.day).toBe(2);
    expect(s.timeOfDay).toBe(WORK_START);
    expect(s.farmerEnergy).toBe(100);
  });

  it('permite comida o siesta solo una vez por día, avanza a la tarde y recupera energía', () => {
    const s = new FarmSimulation();
    s.timeOfDay = 0.1;
    s.farmerEnergy = 10;
    expect(s.getRestAvailability().canRest).toBe(true);
    const res = s.restAtFarmerHouse({ sleep: false });
    expect(res.success).toBe(true);
    expect(s.day).toBe(1);
    expect(s.timeOfDay).toBeGreaterThanOrEqual(0.58);
    expect(s.farmerEnergy).toBe(100);

    // Segundo intento en el mismo día debe ser rechazado
    expect(s.getRestAvailability().canRest).toBe(false);
    expect(s.restAtFarmerHouse({ sleep: false }).success).toBe(false);
  });

  it('habilita comida o siesta nuevamente al avanzar al siguiente día', () => {
    const s = new FarmSimulation();
    s.timeOfDay = 0.5;
    expect(s.restAtFarmerHouse({ sleep: false }).success).toBe(true);
    expect(s.restAtFarmerHouse({ sleep: false }).success).toBe(false);

    // Al avanzar el día se vuelve a habilitar
    s.advanceDay('clear');
    expect(s.getRestAvailability().canRest).toBe(true);
    expect(s.restAtFarmerHouse({ sleep: false }).success).toBe(true);
  });

  it('dormir de noche avanza exactamente un día y recupera energía', () => {
    const s = new FarmSimulation();
    s.timeOfDay = WORK_END;
    expect(isBedtime(s.timeOfDay)).toBe(true);
    s.farmerEnergy = 5;
    expect(s.restAtFarmerHouse({ sleep: true }).success).toBe(true);
    expect(s.day).toBe(2);
    expect(s.farmerEnergy).toBe(100);
  });
});
