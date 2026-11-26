import { describe, it, expect } from 'vitest';
import { FarmSimulation } from '../src/simulation/farmSimulation.js';
import { SEED_VARIETIES } from '../src/simulation/constants.js';
import { updatePestPanel } from '../src/ui/pestPanel.js';

describe('Presupuesto y operaciones pagadas', () => {
  it('cobra el precio de cinco dosis para llenar un lote', () => {
    for (const [id, total] of [['native_community', 10000], ['commercial_certified', 38000]]) {
      const s = new FarmSimulation('precision');
      const initial = s.budget;
      expect(s.buySeeds(id, 5).success).toBe(true);
      expect(initial - s.budget).toBe(total);
    }
  });
  it('actualiza el HUD cuando solo cambia el presupuesto', () => {
    const budget = { textContent: '' };
    const list = { replaceChildren() {} };
    const doc = { getElementById: id => id === 'live-player-budget' ? budget : id === 'pest-status-list' ? list : null, querySelectorAll: () => [] };
    const state = { budget: 10000, plots: {}, farmerEnergy: 100 };
    updatePestPanel(state, doc);
    expect(budget.textContent).toContain('10.000');
    updatePestPanel({ ...state, budget: 7500 }, doc);
    expect(budget.textContent).toContain('7.500');
  });
  it('compra semillas una sola vez y sembrar consume inventario sin volver a cobrar', () => {
    const s = new FarmSimulation('subsistence'); s.enableRows();
    const initial = s.budget;
    expect(s.buySeeds('native_community', 2).success).toBe(true);
    expect(s.budget).toBe(initial - SEED_VARIETIES.NATIVE_COMMUNITY.cost * 2);
    const purchased = s.budget;
    s.selectRow('plot_1', 0); s.prepareSoil('plot_1');
    expect(s.plant('plot_1').success).toBe(true);
    expect(s.budget).toBe(purchased);
  });
  it('rechaza cantidades inválidas y operaciones sin saldo sin entregar productos', () => {
    const s = new FarmSimulation(); const before = s.budget;
    for (const qty of [0, -2, 1.5, Infinity, NaN]) expect(s.buySeeds('native_community', qty).success).toBe(false);
    expect(s.budget).toBe(before);
    s.budget = 0;
    const seeds = s.nativeSeedInventory, compost = s.fertilizerStock.compost;
    expect(s.buySeeds('native_community').success).toBe(false);
    expect(s.buyFertilizer('compost').success).toBe(false);
    expect(s.nativeSeedInventory).toBe(seeds); expect(s.fertilizerStock.compost).toBe(compost);
  });
  it('cuadra saldo, gastos de compra, agua y mantenimiento', () => {
    const s = new FarmSimulation('subsistence'); const initial = s.budget;
    s.buyFertilizer('compost'); s.refillWater(); s.advanceDay('clear');
    expect(s.getState().economy.totalExpenses).toBe(initial - s.budget);
    expect(s.getState().economy.maintenanceExpenses).toBeGreaterThan(0);
  });
  it('el riego automático no entrega agua gratis cuando falta presupuesto', () => {
    const s = new FarmSimulation('precision');
    s.plots.plot_2.isPlanted = true; s.plots.plot_2.moisture = 20; s.budget = 0;
    const water = s.waterReserve;
    s.advanceDay('clear');
    expect(s.waterReserve).toBe(water);
    expect(s.lastAutoAction).toContain('presupuesto insuficiente');
    expect(s.canStartContinuousIrrigation('plot_2').canStart).toBe(false);
  });
});
