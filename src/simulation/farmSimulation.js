import {
  CROP_STAGES,
  EDUCATIONAL_DISCLAIMER,
  MODE_CONFIGS,
  PLOT_TEMPLATES,
  SEED_VARIETIES,
  SIMULATION_MODES,
  WEATHER_EVENTS,
  formatCOP,
  normalizeMode
} from './constants.js';
import {
  applyCompostEffectsToPlot,
  calculateDailyEvaporation,
  computeSensorTelemetry,
  getPlotsNeedingAutoIrrigation
} from './modes.js';
import {
  advancePlotDay,
  buildHarvestReport,
  calculateProjectedYield,
  syncPlotStageAndVisual
} from './economy.js';

import { advancePests, resetPests, getPestAction } from './pests.js';
import { fertilizerAdvice, advanceFertilizer } from './fertilizer.js';
import { WORK_START, WORK_END, isBedtime } from '../gameplay/workSchedule.js';

let activeSimulationInstance = null;

/**
 * Motor de Simulación Agrícola Educativa de AgroRescate 3D.
 * Gestiona las tres modalidades (subsistencia, precisión, ecológica),
 * etapas del cultivo de lechuga, variables de suelo/salud, tiempo virtual,
 * economía y reportes de cosecha sin acoplamiento con Three.js ni DOM.
 */
export class FarmSimulation {
  constructor(initialMode = SIMULATION_MODES.PRECISION, options = {}) {
    this.mode = normalizeMode(initialMode);
    this.initializeFarm(this.mode);

    if (options.registerAsActive !== false) {
      activeSimulationInstance = this;
    }
  }

  /**
   * Reinicia o inicializa el estado completo de la finca según la modalidad.
   * @param {'subsistence' | 'precision' | 'ecological'} mode
   * @returns {object} Estado inicializado de la finca
   */
  initializeFarm(mode = SIMULATION_MODES.PRECISION) {
    const canonicalMode = normalizeMode(mode);
    const config = MODE_CONFIGS[canonicalMode];

    this.mode = canonicalMode;
    this.modeConfig = config;
    this.day = 1;
    this.activePlotId = config.primaryPlotId;
    this.plotRows = null;
    this.goalReached = false;

    this.initialBudget = config.initialBudget;
    this.budget = config.initialBudget;
    this.waterReserve = config.initialWater;
    this.maxWater = config.maxWater;
    this.soilQuality = config.initialSoilQuality;
    this.waterConsumptionPerIrrigation = config.waterPerIrrigation;

    this.waterConsumed = 0;
    this.harvestedTotalKg = 0;
    this.autoIrrigationEnabled = Boolean(config.supportsAutoIrrigation);
    this.autoIrrigationThreshold = config.autoIrrigationThreshold ?? 45;
    this.dailyLog = [];
    this.autoIrrigationsTriggered = 0;
    this.compostApplications = 0;
    this.lastAutoAction = null;

    this._continuousMoistureAcc = 0;
    this._continuousWaterAcc = 0;
    this._continuousCostWaterAcc = 0;
    this._continuousHealthAcc = 0;
    this._energyRecoveryAcc = 0;

    this.farmerEnergy = 100;
    this.timeOfDay = WORK_START;
    this.lastSiestaDay = -1;
    this.maxFarmerEnergy = 100;
    this.selectedSeedId = SEED_VARIETIES.NATIVE_COMMUNITY.id;
    this.ownSeedInventory = 0;
    // Inventario de semillas compradas en la tienda
    this.nativeSeedInventory = 0;
    this.commercialSeedInventory = 0;
    this.compostBagsInventory = canonicalMode === SIMULATION_MODES.ECOLOGICAL ? 2 : 0;
    this.fertilizerStock = { compost: 2, nutrients: 2 };
    this.cropResidues = 2;
    this.compostBatch = null;
    this.currentWeather = WEATHER_EVENTS.CLEAR;
    this.enableDynamicWeather ??= false;
    this.weatherHistory = [];

    this.economy = {
      seedExpenses: 0,
      irrigationExpenses: 0,
      compostExpenses: 0,
      waterExpenses: 0,
      maintenanceExpenses: 0,
      pestExpenses: 0,
      totalRevenue: 0
    };

    this.harvestSequence = 0;
    this.lastHarvest = null;
    this.harvestHistory = [];
    this.recentEvents = [
      `Día 1: Finca iniciada en ${config.name}.`
    ];

    this.plots = {};
    for (const tpl of PLOT_TEMPLATES) {
      const plotCfg = canonicalMode === SIMULATION_MODES.INTEGRATED
        ? (MODE_CONFIGS[tpl.modeAffinity] || config)
        : config;
      const plot = {
        id: tpl.id,
        name: tpl.name,
        modeAffinity: canonicalMode === SIMULATION_MODES.INTEGRATED ? tpl.modeAffinity : canonicalMode,
        cropSpecies: tpl.cropSpecies,
        cropName: tpl.cropName,
        isPlanted: false,
        isPrepared: false,
        daysGrown: 0,
        daysToMature: tpl.daysToMature,
        moisture: tpl.initialMoisture,
        fertility: plotCfg.initialSoilQuality,
        health: 90,
        visualState: 0,
        stage: CROP_STAGES.UNPLANTED,
        stageLabel: 'Sin sembrar',
        stageIndex: 0,
        isWithered: false,
        composted: false,
        compostCount: 0,
        waterAppliedL: 0,
        baseYieldKg: tpl.baseYieldKg,
        yieldKg: tpl.baseYieldKg,
        marketValuePerKg: tpl.marketValuePerKg,
        seedVariety: null
      };
      resetPests(plot);
      syncPlotStageAndVisual(plot);
      this.plots[tpl.id] = plot;
    }

    if (canonicalMode === SIMULATION_MODES.INTEGRATED) {
      this._recomputeFarmSoilQuality();
    }

    if (this.rowMode) this.enableRows();
    return this.getState();
  }

  enableRows() {
    this.rowMode = true;
    this.requirePreparation = true;
    this.plotRows = Object.fromEntries(Object.entries(this.plots).map(([id, plot]) => {
      const count = 5;
      return [id, Array.from({ length: count }, (_, index) => ({ ...JSON.parse(JSON.stringify(plot)), rowCount: count, rowIndex: index, baseYieldKg: plot.baseYieldKg / count, yieldKg: plot.baseYieldKg / count, name: `${plot.name} · Surco ${index + 1}` }))];
    }));
    for (const id of Object.keys(this.plots)) this.plots[id] = this.plotRows[id][0];
  }

  selectRow(plotId, index) {
    if (!this.plotRows?.[plotId]?.[index]) return false;
    this.plots[plotId] = this.plotRows[plotId][index];
    this.activePlotId = plotId;
    return true;
  }

  getAllRows() {
    return this.plotRows ? Object.values(this.plotRows).flat() : Object.values(this.plots);
  }

  _getPlotModeConfig(plot) {
    if (this.rowMode && plot?.rowIndex !== undefined && !this._resolvingRowConfig) {
      this._resolvingRowConfig = true;
      let cfg;
      try { cfg = this._getPlotModeConfig(plot); } finally { this._resolvingRowConfig = false; }
      const labor = cfg.laborProfile;
      return { ...cfg, seedCost: Math.ceil(cfg.seedCost / plot.rowCount), waterPerIrrigation: Math.ceil(cfg.waterPerIrrigation / plot.rowCount), irrigationCost: Math.ceil(cfg.irrigationCost / plot.rowCount), laborProfile: { ...labor, prepareEnergy: Math.ceil(labor.prepareEnergy * 0.6), plantEnergy: Math.ceil(labor.plantEnergy * 0.6), harvestEnergy: Math.ceil(labor.harvestEnergy * 0.6) } };
    }
    if (this.mode === SIMULATION_MODES.INTEGRATED && plot?.modeAffinity) {
      return MODE_CONFIGS[plot.modeAffinity] || this.modeConfig;
    }
    return this.modeConfig;
  }

  /**
   * Selecciona la parcela activa para inspeccionar o ejecutar acciones por defecto.
   * @param {string} plotId
   */
  setActivePlot(plotId) {
    if (!plotId || !this.plots[plotId]) {
      return { success: false, message: 'Parcela no encontrada', state: this.getState() };
    }
    this.activePlotId = plotId;
    return {
      success: true,
      activePlotId: this.activePlotId,
      state: this.getState()
    };
  }

  /**
   * Siembra lechuga en una parcela específica con la variedad seleccionada.
   * @param {string} [plotId]
   * @param {string} [seedVarietyId]
   */
  plant(plotId, seedVarietyId = null) {
    const target = this._resolvePlotForPlant(plotId);
    if (!target) {
      return { success: false, message: 'Parcela no encontrada' };
    }

    this.activePlotId = target.id;

    if (target.isPlanted) {
      return { success: false, message: `${target.name} ya se encuentra sembrada` };
    }

    if (this.requirePreparation && !target.isPrepared) {
      return { success: false, message: `Primero prepara el terreno de ${target.name}` };
    }

    const plotCfg = this._getPlotModeConfig(target);

    // Variedad de semilla (propia, criolla comunitaria o comercial certificada)
    // Si la llamada no especificó variedad, usar la afinidad de la modalidad o la semilla seleccionada
    let chosenSeed = null;
    if (seedVarietyId && SEED_VARIETIES[seedVarietyId.toUpperCase()]) {
      chosenSeed = SEED_VARIETIES[seedVarietyId.toUpperCase()];
    } else if (seedVarietyId) {
      chosenSeed = Object.values(SEED_VARIETIES).find((v) => v.id === seedVarietyId);
    }

    if (!chosenSeed) {
      if (this.selectedSeedId) {
        chosenSeed = Object.values(SEED_VARIETIES).find((v) => v.id === this.selectedSeedId);
      }
      if (!chosenSeed) {
        chosenSeed = plotCfg.seedCost > 20000 ? SEED_VARIETIES.COMMERCIAL_CERTIFIED : SEED_VARIETIES.NATIVE_COMMUNITY;
      }
    }

    let seedCost = plotCfg.seedCost !== undefined ? plotCfg.seedCost : chosenSeed.cost;
    const plantEnergy = plotCfg.laborProfile?.plantEnergy ?? 15;
    if (this.farmerEnergy < plantEnergy) {
      return {
        success: false,
        message: '¡Demasiado cansado para sembrar! Descansa en la Casa Campesina con agua de panela para recuperar energía.',
        farmerEnergy: this.farmerEnergy,
        state: this.getState()
      };
    }

    if (chosenSeed.id === SEED_VARIETIES.OWN_HARVEST.id) {
      if (this.ownSeedInventory <= 0) {
        return {
          success: false,
          message: 'No tienes semillas de semillero propio. Cosecha con salud >80% para obtenerlas.'
        };
      }
      this.ownSeedInventory -= 1;
      seedCost = 0;
    } else if (chosenSeed.id === SEED_VARIETIES.NATIVE_COMMUNITY.id) {
      if (this.nativeSeedInventory <= 0) {
        return {
          success: false,
          message: '🌱 No tienes semillas criollas en inventario. Ve al Centro de Acopio y cómpralas primero.'
        };
      }
      this.nativeSeedInventory -= 1;
      seedCost = 0; // ya se pagó al comprar
    } else if (chosenSeed.id === SEED_VARIETIES.COMMERCIAL_CERTIFIED.id) {
      if (this.commercialSeedInventory <= 0) {
        return {
          success: false,
          message: '🏷️ No tienes semillas comerciales en inventario. Ve al Centro de Acopio y cómpralas primero.'
        };
      }
      this.commercialSeedInventory -= 1;
      seedCost = 0; // ya se pagó al comprar
    } else {
      // Variedad desconocida: cobrar directamente como fallback
      if (this.budget < seedCost) {
        return {
          success: false,
          message: `Presupuesto insuficiente para semillas (${formatCOP(seedCost, { withCurrency: true })} requeridos)`
        };
      }
      this.budget -= seedCost;
      this.economy.seedExpenses += seedCost;
    }

    target.isPlanted = true;
    target.seedVariety = { ...chosenSeed };
    target.daysGrown = 0;
    target.daysToMature = target.daysToMature || chosenSeed.daysToMature;
    target.health = 90;
    target.waterAppliedL = 0;
    target.isWithered = false;

    // Gasto de energía campesina al sembrar según modalidad agrícola
    this.consumeFarmerEnergy(plantEnergy);

    const { projectedKg } = calculateProjectedYield(target, plotCfg);
    target.yieldKg = projectedKg;
    syncPlotStageAndVisual(target);

    const costMsg = seedCost > 0 ? `(-${formatCOP(seedCost)} COP)` : '(semilla propia $0 COP)';
    const msg = `Sembraste ${chosenSeed.shortName} en ${target.name} ${costMsg}`;
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      message: msg,
      plot: { ...target },
      seedVariety: chosenSeed,
      state: this.getState()
    };
  }

  /**
   * Consume energía física del campesino.
   * @param {number} amount
   */
  consumeFarmerEnergy(amount = 10) {
    this.farmerEnergy = Math.max(0, Math.round(this.farmerEnergy - amount));
    return this.farmerEnergy;
  }

  /** Recuperación natural durante una jornada activa: 1 punto cada 4 segundos. */
  recoverFarmerEnergy(deltaSeconds = 0, pointsPerSecond = 0.25) {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0 || this.farmerEnergy >= this.maxFarmerEnergy) {
      return { recovered: 0, farmerEnergy: this.farmerEnergy };
    }
    this._energyRecoveryAcc += deltaSeconds * pointsPerSecond;
    const recovered = Math.floor(this._energyRecoveryAcc);
    if (recovered <= 0) return { recovered: 0, farmerEnergy: this.farmerEnergy };
    this._energyRecoveryAcc -= recovered;
    const previous = this.farmerEnergy;
    this.farmerEnergy = Math.min(this.maxFarmerEnergy, this.farmerEnergy + recovered);
    return { recovered: this.farmerEnergy - previous, farmerEnergy: this.farmerEnergy };
  }

  /**
   * El campesino descansa en su casa humilde (agua de panela, siesta o dormir).
   */
  getRestAvailability() {
    const isDayActive = this.timeOfDay < WORK_END;
    return {
      canRest: this.lastSiestaDay !== this.day && isDayActive,
      canSleep: true,
      restLabel: this.lastSiestaDay === this.day
        ? '☕ Comida o siesta (Ya tomada hoy)'
        : '☕ Comida o siesta · Pasa a la tarde (1 vez/día)',
      restReason: this.lastSiestaDay === this.day
        ? 'Ya tomaste tu comida o siesta de hoy. Solo se puede hacer una vez por día.'
        : 'Toma una pausa para almorzar o reposar: recupera energía al 100% y avanza a la tarde.',
      sleepReason: 'Descansar en la cama campesina y avanzar al siguiente día (07:00).'
    };
  }

  restAtFarmerHouse({ sleep = false } = {}) {
    const availability = this.getRestAvailability();
    if (!(sleep ? availability.canSleep : availability.canRest)) {
      return { success: false, message: sleep ? availability.sleepReason : availability.restReason };
    }
    const previousDay = this.day;
    if (sleep) {
      this.advanceDay();
      this.timeOfDay = WORK_START;
    } else {
      this.lastSiestaDay = this.day;
      this.timeOfDay = Math.max(this.timeOfDay, 0.58);
    }
    this.farmerEnergy = this.maxFarmerEnergy;
    const quotes = [
      '«Tierra que da de comer, merece que la aprendas a querer.»',
      '«A buen árbol que da sombra, buena tierra que lo nutre.»',
      '«El que siembra en su tierra con esmero, come de su cosecha primero.»',
      '«La semilla criolla resiste el verano porque conoce su suelo colombiano.»',
      '«Quien cuida el agua en la quebrada, asegura el pan de la madrugada.»'
    ];
    const quote = quotes[Math.floor(Math.random() * quotes.length)];
    const msg = sleep
      ? `Descanso profundo en la casa campesina. Ha comenzado el Día ${this.day}. Energía 100%. ${quote}`
      : `Comida campesina y siesta reparadora. Son las 14:00 (Tarde). Energía 100%. ${quote}`;
    this._recordEvent(`Día ${this.day}: ${sleep ? 'Dormir y avanzar de día' : 'Comida/siesta de la tarde'}`);
    return {
      success: true,
      message: msg,
      slept: sleep,
      previousDay,
      newDay: this.day,
      timeOfDay: this.timeOfDay,
      quote,
      farmerEnergy: this.farmerEnergy,
      restAvailability: this.getRestAvailability(),
      state: this.getState()
    };
  }

  _resolveIrrigationTargets(plotId) {
    if (plotId) {
      return [this.plots[plotId]];
    }
    const planted = this.getAllRows().filter((p) => p.isPlanted);
    return planted.length > 0 ? planted : this.getAllRows();
  }

  _applyPlotMoistureEffects(plot, moistureGain, waterL, healthGain = 0, maxMoisture = 100) {
    const cap = Math.min(100, Math.max(0, Number(maxMoisture) || 100));
    plot.moisture = Math.max(plot.moisture, Math.min(cap, plot.moisture + moistureGain));
    plot.waterAppliedL += waterL;

    if (plot.isPlanted) {
      if (plot.isWithered && plot.moisture >= 15) {
        plot.isWithered = false;
        plot.health = Math.max(35, Math.min(100, plot.health + 15));
      } else if (healthGain > 0 && plot.moisture <= 85) {
        plot.health = Math.min(100, plot.health + healthGain);
      }
      const { projectedKg } = calculateProjectedYield(plot, this._getPlotModeConfig(plot));
      plot.yieldKg = projectedKg;
    }

    syncPlotStageAndVisual(plot);
  }

  /**
   * Devuelve los IDs de parcelas sembradas que están bajo el umbral IoT en tiempo real.
   * Solo aplica cuando la modalidad soporta riego automático y está activado.
   * @returns {string[]}
   */
  getPlotsNeedingRealtimeAutoIrrigation() {
    if (!this.modeConfig.supportsAutoIrrigation || !this.autoIrrigationEnabled || this.waterReserve < 1) {
      return [];
    }
    return getPlotsNeedingAutoIrrigation(this.plots, this.autoIrrigationThreshold)
      .filter((p) => this._getPlotModeConfig(p).supportsAutoIrrigation)
      .map((p) => p.id);
  }

  /**
   * Registra una activación automática IoT en tiempo real en bitácora y telemetría.
   * @param {string[]} plotIds
   * @param {number} totalMoistureGain
   * @param {number} totalWaterUsedL
   */
  recordAutoIrrigationSession(plotIds, totalMoistureGain, totalWaterUsedL) {
    if (!Array.isArray(plotIds) || plotIds.length === 0 || (totalWaterUsedL <= 0 && totalMoistureGain <= 0)) {
      return null;
    }
    this.autoIrrigationsTriggered += 1;
    const names = plotIds.join(', ');
    this.lastAutoAction = `Riego automático IoT activado en ${names} (+${totalMoistureGain}% humedad, -${totalWaterUsedL} L)`;
    this._recordEvent(`Día ${this.day}: ${this.lastAutoAction}`);
    return this.lastAutoAction;
  }

  /**
   * Verifica si la bomba continua puede encenderse (hay agua y parcelas bajo 100%).
   * @param {string} [plotId]
   */
  canStartContinuousIrrigation(plotId = null) {
    if (plotId && !this.plots[plotId]) {
      return { canStart: false, reason: 'not_found', message: 'Parcela no encontrada' };
    }
    if (this.waterReserve < 1) {
      return {
        canStart: false,
        reason: 'empty_tank',
        message: '¡Reserva de agua insuficiente en el tanque! Recarga agua para continuar.'
      };
    }
    const cfg = plotId ? this._getPlotModeConfig(this.plots[plotId]) : this.modeConfig;
    if (cfg.irrigationCost > 0 && this.budget < cfg.irrigationCost) return { canStart: false, reason: 'insufficient_budget', message: 'No alcanza el presupuesto para encender el riego.' };
    const needingWater = this._resolveIrrigationTargets(plotId).filter((p) => p.moisture < 100);
    if (needingWater.length === 0) {
      return {
        canStart: false,
        reason: 'all_full',
        message: 'La humedad del suelo ya se encuentra al 100%.'
      };
    }
    return {
      canStart: true,
      targetPlotIds: needingWater.map((p) => p.id)
    };
  }

  /**
   * Aplica un pulso incremental de riego continuo en función del tiempo activo (segundos).
   * Evita llenado instantáneo al encender/apagar repetidamente la bomba.
   * @param {number} [deltaSeconds=0.5]
   * @param {string|null} [plotId=null]
   * @param {number} [cycleSeconds=5] Duración en segundos equivalente a un ciclo completo
   * @param {number} [maxMoisture=100] Humedad objetivo máxima para detener el pulso
   */
  irrigateContinuousStep(deltaSeconds = 0.5, plotId = null, cycleSeconds = 5, maxMoisture = 100) {
    if (plotId && !this.plots[plotId]) {
      return { success: false, applied: false, message: 'Parcela no encontrada' };
    }

    const capMoisture = Math.min(100, Math.max(1, Number(maxMoisture) || 100));
    const allTargets = this._resolveIrrigationTargets(plotId);

    const needingWater = allTargets.filter((p) => p.moisture < capMoisture);
    if (needingWater.length === 0) {
      return {
        success: false,
        applied: false,
        stoppedReason: capMoisture >= 100 ? 'all_full' : 'target_reached',
        message: `💧 Humedad objetivo (${capMoisture}%) alcanzada — Riego detenido`,
        irrigatedPlotIds: []
      };
    }

    if (this.waterReserve < 1) {
      return {
        success: false,
        applied: false,
        stoppedReason: 'empty_tank',
        message: '¡Reserva de agua agotada! Riego detenido automáticamente.',
        irrigatedPlotIds: []
      };
    }

    const stepCfg = plotId ? this._getPlotModeConfig(this.plots[plotId]) : this.modeConfig;
    const safeDelta = Math.max(0, Number(deltaSeconds) || 0);
    const safeCycle = Math.max(0.5, Number(cycleSeconds) || 5);
    const fraction = Math.min(1, safeDelta / safeCycle);

    this._continuousMoistureAcc += stepCfg.moistureGainPerIrrigation * fraction;
    this._continuousWaterAcc += stepCfg.waterPerIrrigation * fraction;
    this._continuousHealthAcc += 2 * fraction;

    const desiredMoisture = Math.floor(this._continuousMoistureAcc);
    const desiredWaterL = Math.floor(this._continuousWaterAcc);
    const healthStep = Math.floor(this._continuousHealthAcc);

    if (desiredMoisture <= 0 && desiredWaterL <= 0) {
      return {
        success: true,
        applied: false,
        moistureGain: 0,
        waterUsedL: 0,
        stoppedReason: null,
        irrigatedPlotIds: needingWater.map((p) => p.id),
        waterReserve: this.waterReserve,
        waterConsumed: this.waterConsumed
      };
    }

    const waterCostL = Math.min(this.waterReserve, desiredWaterL);
    const waterRatio = desiredWaterL > 0 ? waterCostL / desiredWaterL : 1;
    const effectiveMoisture = desiredWaterL > 0 && waterCostL === 0
      ? 0
      : Math.max(0, Math.round(desiredMoisture * waterRatio));

    const pendingCash = this._continuousCostWaterAcc + waterCostL * stepCfg.irrigationCost / stepCfg.waterPerIrrigation;
    const cashCost = Math.floor(pendingCash);
    if (this.budget < cashCost) return { success: false, applied: false, stoppedReason: 'insufficient_budget', message: 'Presupuesto insuficiente para continuar el riego.', moistureGain: 0, waterUsedL: 0 };
    this._continuousMoistureAcc = Math.max(0, this._continuousMoistureAcc - desiredMoisture);
    this._continuousWaterAcc = Math.max(0, this._continuousWaterAcc - desiredWaterL);
    this._continuousHealthAcc = Math.max(0, this._continuousHealthAcc - healthStep);

    this.waterReserve -= waterCostL;
    this.waterConsumed += waterCostL;

    this._continuousCostWaterAcc = pendingCash - cashCost;
    this.budget -= cashCost;
    this.economy.irrigationExpenses += cashCost;

    const perPlotWater = waterCostL > 0 ? Math.max(1, Math.round(waterCostL / needingWater.length)) : 0;
    for (const p of needingWater) {
      this._applyPlotMoistureEffects(p, effectiveMoisture, perPlotWater, healthStep, capMoisture);
    }

    const stillNeedsWater = allTargets.some((p) => p.moisture < capMoisture);
    let stoppedReason = null;
    if (!stillNeedsWater) {
      stoppedReason = capMoisture >= 100 ? 'all_full' : 'target_reached';
    } else if (this.waterReserve < 1) {
      stoppedReason = 'empty_tank';
    }

    return {
      success: true,
      applied: effectiveMoisture > 0 || waterCostL > 0,
      moistureGain: effectiveMoisture,
      waterUsedL: waterCostL,
      cashCost,
      stoppedReason,
      irrigatedPlotIds: needingWater.map((p) => p.id),
      waterReserve: this.waterReserve,
      waterConsumed: this.waterConsumed,
      state: this.getState()
    };
  }

  /**
   * Registra un resumen único de sesión de riego continuo en la bitácora.
   * @param {number} totalMoistureGain
   * @param {number} totalWaterUsedL
   */
  recordContinuousIrrigationSummary(totalMoistureGain, totalWaterUsedL) {
    if (totalWaterUsedL <= 0 && totalMoistureGain <= 0) return;
    const msg = `Riego continuo en finca (+${totalMoistureGain}% humedad, -${totalWaterUsedL} L)`;
    this._recordEvent(`Día ${this.day}: ${msg}`);
    return msg;
  }

  /**
   * Riega una parcela específica o todas las parcelas sembradas.
   * @param {string} [plotId]
   */
  irrigate(plotId) {
    if (plotId && !this.plots[plotId]) {
      return { success: false, message: 'Parcela no encontrada' };
    }

    const targetCfg = plotId ? this._getPlotModeConfig(this.plots[plotId]) : this.modeConfig;
    const waterCostL = targetCfg.waterPerIrrigation;
    if (this.waterReserve < waterCostL) {
      return {
        success: false,
        message: '¡Reserva de agua insuficiente en el tanque! Recarga agua para continuar.'
      };
    }

    const targetPlots = this._resolveIrrigationTargets(plotId);
    if (plotId) {
      this.activePlotId = plotId;
    }

    let cashCost = targetCfg.irrigationCost;
    let emergencyManualNote = '';
    if (this.budget < cashCost) {
      if (this.mode === SIMULATION_MODES.SUBSISTENCE || targetCfg.id === SIMULATION_MODES.SUBSISTENCE) {
        cashCost = 0;
        emergencyManualNote = ' (riego manual sin costo operativo)';
      } else {
        return {
          success: false,
          message: `Presupuesto insuficiente para operar el riego (${formatCOP(cashCost, { withCurrency: true })} requeridos)`
        };
      }
    }

    this.waterReserve -= waterCostL;
    this.waterConsumed += waterCostL;
    this.budget -= cashCost;
    this.economy.irrigationExpenses += cashCost;

    const perPlotWater = Math.round(waterCostL / targetPlots.length);

    for (const p of targetPlots) {
      const pCfg = this._getPlotModeConfig(p);
      this._applyPlotMoistureEffects(p, pCfg.moistureGainPerIrrigation, perPlotWater, 2);
    }

    const targetLabel = plotId ? this.plots[plotId].name : 'la finca';
    const costSuffix = cashCost > 0 ? `, -${formatCOP(cashCost)} COP` : emergencyManualNote;
    const msg = `Riego aplicado en ${targetLabel} (-${waterCostL} L${costSuffix})`;
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      message: msg,
      irrigatedPlotIds: targetPlots.map((p) => p.id),
      waterReserve: this.waterReserve,
      waterConsumed: this.waterConsumed,
      state: this.getState()
    };
  }

  /**
   * Recarga agua al tanque principal desde la red/reservorio local.
   * @param {number} [liters]
   */
  refillWater(liters) {
    const amount = Number.isFinite(liters) && liters > 0
      ? Math.round(liters)
      : this.modeConfig.waterRefillLiters;
    const cost = this.modeConfig.waterRefillCost;

    if (this.waterReserve >= this.maxWater) {
      return {
        success: false,
        message: 'El tanque de agua ya se encuentra al 100% de su capacidad.'
      };
    }

    if (this.budget < cost) {
      return {
        success: false,
        message: `Presupuesto insuficiente para recargar agua (${formatCOP(cost, { withCurrency: true })} requeridos).`
      };
    }

    const added = Math.min(amount, this.maxWater - this.waterReserve);
    this.waterReserve += added;
    this.budget -= cost;
    this.economy.waterExpenses += cost;

    const msg = `Tanque recargado con +${added} L (-${formatCOP(cost)} COP)`;
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      message: msg,
      waterAdded: added,
      waterReserve: this.waterReserve,
      state: this.getState()
    };
  }

  /**
   * Exige preparar el terreno antes de sembrar (flujo completo del videojuego).
   * @param {boolean} enabled
   */
  setRequirePreparation(enabled) {
    this.requirePreparation = Boolean(enabled);
  }

  /**
   * Prepara (ara) el terreno de una parcela para habilitar la siembra con esfuerzo físico.
   * @param {string} [plotId]
   */
  prepareSoil(plotId) {
    const target = this.plots[plotId || this.activePlotId];
    if (!target) return { success: false, message: 'Parcela no encontrada' };
    this.activePlotId = target.id;
    if (target.isPlanted) return { success: false, message: `${target.name} ya tiene un cultivo sembrado` };
    if (target.isPrepared) return { success: false, message: `${target.name} ya está preparada` };

    const plotCfg = this._getPlotModeConfig(target);
    const prepareEnergy = plotCfg.laborProfile?.prepareEnergy ?? 20;

    if (this.farmerEnergy < prepareEnergy) {
      return {
        success: false,
        message: '¡No tienes fuerzas para labrar la tierra con la azada! Descansa en la Casa Campesina con agua de panela.',
        farmerEnergy: this.farmerEnergy,
        state: this.getState()
      };
    }

    this.consumeFarmerEnergy(prepareEnergy);

    target.isPrepared = true;
    target.stageLabel = 'Terreno preparado';
    const msg = `Labraste con azada los surcos de ${target.name} (energía campesina gastada)`;
    this._recordEvent(`Día ${this.day}: ${msg}`);
    return {
      success: true,
      message: msg,
      plot: { ...target },
      farmerEnergy: this.farmerEnergy,
      state: this.getState()
    };
  }

  /**
   * Configura el umbral de humedad (%) que dispara el riego automático (Precisión).
   * Parámetro didáctico, limitado a [20, 80].
   * @param {number} value
   */
  setAutoIrrigationThreshold(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return { success: false, message: 'Umbral inválido' };
    this.autoIrrigationThreshold = Math.max(20, Math.min(80, Math.round(v)));
    const msg = `Umbral de riego automático: ${this.autoIrrigationThreshold}%`;
    this._recordEvent(`Día ${this.day}: ${msg}`);
    return { success: true, message: msg, threshold: this.autoIrrigationThreshold, state: this.getState() };
  }

  /**
   * Activa o desactiva el riego automático en modalidad Precisión.
   * @param {boolean} enabled
   */
  setAutoIrrigation(enabled) {
    if (!this.modeConfig.supportsAutoIrrigation) {
      return {
        success: false,
        message: 'El riego automático solo está disponible en Agricultura de Precisión.',
        state: this.getState()
      };
    }

    this.autoIrrigationEnabled = Boolean(enabled);
    const msg = this.autoIrrigationEnabled
      ? 'Riego automático IoT activado'
      : 'Riego automático IoT desactivado';
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      autoIrrigationEnabled: this.autoIrrigationEnabled,
      message: msg,
      state: this.getState()
    };
  }

  /**
   * Avanza un día virtual de forma determinista y reproducible con clima y costo operativo.
   */
  advanceDay(forcedWeatherId = null) {
    this.day += 1;
    this.lastAutoAction = null;
    let autoIrrigatedPlotIds = [];

    // 1. Costo operativo diario de mantenimiento de la finca
    const maintenance = this.modeConfig.dailyMaintenanceCost || 0;
    if (maintenance > 0 && this.budget >= maintenance) {
      this.budget -= maintenance;
      this.economy.maintenanceExpenses = (this.economy.maintenanceExpenses || 0) + maintenance;
    }

    // 2. Selección de evento climático andino
    if (forcedWeatherId && WEATHER_EVENTS[forcedWeatherId.toUpperCase()]) {
      this.currentWeather = WEATHER_EVENTS[forcedWeatherId.toUpperCase()];
    } else if (forcedWeatherId === 'random' || this.enableDynamicWeather) {
      const roll = Math.random();
      if (roll < 0.50 || this.day <= 2) {
        this.currentWeather = WEATHER_EVENTS.CLEAR;
      } else if (roll < 0.68) {
        this.currentWeather = WEATHER_EVENTS.HEATWAVE;
      } else if (roll < 0.84) {
        this.currentWeather = WEATHER_EVENTS.TORRENTIAL_RAIN;
      } else if (roll < 0.92) {
        this.currentWeather = WEATHER_EVENTS.FROST_ALERT;
      } else if (roll < 0.97) {
        this.currentWeather = WEATHER_EVENTS.STORM;
      } else {
        this.currentWeather = WEATHER_EVENTS.FLOOD;
      }
    } else {
      this.currentWeather = WEATHER_EVENTS.CLEAR;
    }
    this.weatherHistory.push({ day: this.day, event: this.currentWeather.id });

    // Todos los surcos siguen creciendo aunque no estén seleccionados.
    for (const plot of this.getAllRows()) {
      const plotCfg = this._getPlotModeConfig(plot);
      const baseEvap = calculateDailyEvaporation(plotCfg, plot);
      const effectiveEvap = Math.round(baseEvap * (this.currentWeather.evapMultiplier || 1.0));
      advanceFertilizer(plot, this.currentWeather.id);

      if (this.currentWeather.waterAddedAll > 0) {
        plot.moisture = Math.min(100, plot.moisture + this.currentWeather.waterAddedAll);
      }
      if (this.currentWeather.id === 'flood' && plotCfg.supportsSensor) {
        plot.moisture = Math.max(0, plot.moisture - 20);
      }

      if (this.currentWeather.healthRisk > 0 && plot.isPlanted) {
        const protection = (plot.composted ? 8 : 0) + (plot.seedVariety?.healthResilienceBonus || 0);
        const damage = Math.max(0, this.currentWeather.healthRisk - protection);
        plot.health = Math.max(10, plot.health - damage);
      }

      advancePlotDay(plot, plotCfg, effectiveEvap);
    }

    // Un amanecer recupera lo mínimo; el descanso completo requiere volver a casa.
    this.farmerEnergy = Math.max(this.farmerEnergy, 35);

    // Riego automático en modalidad Precisión / Integral (solo lotes con sensor IoT) cuando la humedad baja del umbral
    if (this.modeConfig.supportsAutoIrrigation && this.autoIrrigationEnabled) {
      const needing = getPlotsNeedingAutoIrrigation(
        this.rowMode ? this.getAllRows() : this.plots,
        this.autoIrrigationThreshold
      ).filter((p) => this._getPlotModeConfig(p).supportsAutoIrrigation);

      if (needing.length > 0) {
        const iotCfg = this._getPlotModeConfig(needing[0]);
        const waterNeeded = this.rowMode ? needing.reduce((sum, row) => sum + this._getPlotModeConfig(row).waterPerIrrigation, 0) : iotCfg.waterPerIrrigation;
        const opCost = this.rowMode ? needing.reduce((sum, row) => sum + this._getPlotModeConfig(row).irrigationCost, 0) : iotCfg.irrigationCost;
        if (this.waterReserve >= waterNeeded && this.budget >= opCost) {
          this.waterReserve -= waterNeeded;
          this.waterConsumed += waterNeeded;
          this.budget -= opCost;
          this.economy.irrigationExpenses += opCost;
          this.autoIrrigationsTriggered += 1;

          const perPlotL = Math.round(waterNeeded / needing.length);
          for (const plot of needing) {
            const pCfg = this._getPlotModeConfig(plot);
            plot.moisture = Math.min(100, plot.moisture + pCfg.moistureGainPerIrrigation);
            plot.waterAppliedL += perPlotL;
            if (plot.isWithered && plot.moisture >= 15) {
              plot.isWithered = false;
              plot.health = Math.max(35, Math.min(100, plot.health + 12));
            }
            const { projectedKg } = calculateProjectedYield(plot, pCfg);
            plot.yieldKg = projectedKg;
            syncPlotStageAndVisual(plot);
          }

          const names = needing.map((p) => p.id).join(', ');
          autoIrrigatedPlotIds = needing.map((p) => p.id);
          this.lastAutoAction = `Riego automático IoT activado en ${names} (-${waterNeeded} L)`;
          this._recordEvent(`Día ${this.day}: ${this.lastAutoAction}`);
        } else {
          this.lastAutoAction = this.waterReserve < waterNeeded ? 'Alerta IoT: humedad baja pero reserva de agua insuficiente' : 'Alerta IoT: presupuesto insuficiente para operar el riego';
          this._recordEvent(`Día ${this.day}: ${this.lastAutoAction}`);
        }
      }
    }

    const pestAlerts = advancePests(Object.fromEntries(this.getAllRows().map((p, i) => [i, p])), this.currentWeather.id);
    for (const plot of this.getAllRows()) {
      if (plot.isPlanted) {
        plot.yieldKg = calculateProjectedYield(plot, this._getPlotModeConfig(plot)).projectedKg;
        syncPlotStageAndVisual(plot);
      }
    }
    pestAlerts.forEach(alert => this._recordEvent(`Día ${this.day}: ${alert}`));
    this._recomputeFarmSoilQuality();
    const snap = this.plots[this.activePlotId];
    this.dailyLog.push({ day: this.day, moisture: snap.moisture, fertility: snap.fertility, health: snap.health, waterReserve: this.waterReserve, budget: this.budget });

    const message = this.lastAutoAction
      ? `Amanece el Día ${this.day}. ${this.lastAutoAction}`
      : `Amanece el Día ${this.day} en la finca`;

    this._recordEvent(`Día ${this.day}: Avance diario completado`);

    return {
      success: true,
      day: this.day,
      autoTriggered: Boolean(this.lastAutoAction),
      autoIrrigatedPlotIds,
      pestAlerts,
      message,
      state: this.getState()
    };
  }

  /**
   * Cosecha una parcela madura (o limpia una parcela marchita) y genera
   * el reporte educativo simplificado según las decisiones del jugador.
   * @param {string} [plotId]
   */
  harvest(plotId) {
    const target = this._resolvePlotForHarvest(plotId);
    if (!target) {
      return { success: false, message: 'Parcela no encontrada' };
    }

    this.activePlotId = target.id;

    if (!target.isPlanted) {
      return { success: false, message: 'No hay cultivos para cosechar en esta parcela' };
    }

    if (target.visualState === 4 || target.isWithered) {
      this.harvestSequence += 1;
      const report = buildHarvestReport({
        harvestId: this.harvestSequence,
        plot: target,
        modeConfig: this.modeConfig,
        harvestKg: 0,
        earnings: 0,
        effectivePricePerKg: 0,
        totalExpenses: this._getTotalExpenses(),
        waterUsedInPlot: target.waterAppliedL,
        day: this.day
      });
      report.qualityGrade = 'Cultivo perdido (D)';
      report.feedback = [
        'El cultivo se perdió por deterioro de salud o humedad crítica.',
        'Vigila el agua y controla los focos de plaga antes de que se propaguen.'
      ];

      this.lastHarvest = report;
      this.harvestHistory.push(report);

      target.isPlanted = false;
      if (this.rowMode) this.cropResidues += 1;
      resetPests(target);
      target.daysGrown = 0;
      target.health = 90;
      target.waterAppliedL = 0;
      target.yieldKg = target.baseYieldKg;
      syncPlotStageAndVisual(target);

      const msg =
        'El cultivo estaba deteriorado. Retiraste los restos y eliminaste el foco de plagas, sin ganancias.';
      this._recordEvent(`Día ${this.day}: ${msg}`);

      return {
        success: true,
        message: msg,
        earnings: 0,
        harvestKg: 0,
        stage: CROP_STAGES.HARVESTED,
        report,
        state: this.getState()
      };
    }

    if (target.daysGrown < target.daysToMature) {
      return {
        success: false,
        message: `El cultivo aún está en ${target.stageLabel.toLowerCase()} (${target.daysGrown}/${target.daysToMature} días)`
      };
    }

    const harvestCfg = this._getPlotModeConfig(target);
    const harvestEnergy = harvestCfg.laborProfile?.harvestEnergy ?? 15;

    if (this.farmerEnergy < harvestEnergy) {
      return {
        success: false,
        message: '¡Agotado para cosechar! Ve a descansar a la Casa Campesina y tómate un agua de panela.',
        farmerEnergy: this.farmerEnergy,
        state: this.getState()
      };
    }
    this.consumeFarmerEnergy(harvestEnergy);
    const { projectedKg, effectivePricePerKg } = calculateProjectedYield(
      target,
      harvestCfg
    );
    const earnings = Math.round(projectedKg * effectivePricePerKg);

    this.budget += earnings;
    this.economy.totalRevenue += earnings;
    this.harvestedTotalKg += projectedKg;

    this.harvestSequence += 1;
    const report = buildHarvestReport({
      harvestId: this.harvestSequence,
      plot: target,
      modeConfig: harvestCfg,
      harvestKg: projectedKg,
      earnings,
      effectivePricePerKg,
      totalExpenses: this._getTotalExpenses(),
      waterUsedInPlot: target.waterAppliedL,
      day: this.day
    });

    this.lastHarvest = report;
    this.harvestHistory.push(report);

    // Desgaste post-cosecha de fertilidad según conservación del suelo
    const postHarvestDrain =
      harvestCfg.id === SIMULATION_MODES.ECOLOGICAL && target.composted
        ? 0
        : harvestCfg.harvestFertilityDrain;
    target.fertility = Math.max(10, target.fertility - postHarvestDrain);

    const healthySeedHarvest = target.health >= 80 && (target.pestPressure || 0) < 40;
    if (this.rowMode) this.cropResidues += 2;
    // Resetear cama de cultivo lista para un nuevo ciclo
    resetPests(target);
    target.isPlanted = false;
    target.isPrepared = false;
    target.daysGrown = 0;
    target.health = 90;
    target.waterAppliedL = 0;
    target.yieldKg = target.baseYieldKg;
    syncPlotStageAndVisual(target);
    this._recomputeFarmSoilQuality();

    // Si la salud fue sobresaliente (>80%), el campesino obtiene semillas propias para el semillero
    let seedBonusMsg = '';
    if (healthySeedHarvest) {
      this.ownSeedInventory += 1;
      seedBonusMsg = ' 🌾 ¡Cosecha limpia! Seleccionaste lechugas madre y obtuviste +1 semilla propia para tu semillero ($0 COP).';
    }

    const msg = `¡Cosecha exitosa! Recolectaste ${projectedKg} kg de ${target.cropName} (+${formatCOP(earnings)} COP).${seedBonusMsg}`;
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      message: msg,
      earnings,
      harvestKg: projectedKg,
      seedGained: healthySeedHarvest,
      ownSeedInventory: this.ownSeedInventory,
      stage: CROP_STAGES.HARVESTED,
      report,
      state: this.getState()
    };
  }

  /**
   * Aplica compost orgánico para mejorar fertilidad, retención hídrica y salud.
   * @param {string} [plotId]
   */
  applyCompost(plotId) {
    if (this.rowMode) return this.applyRowFertilizer(plotId || this.activePlotId);
    if (plotId && !this.plots[plotId]) {
      return { success: false, message: 'Parcela no encontrada' };
    }

    const targetCfg = plotId ? this._getPlotModeConfig(this.plots[plotId]) : this.modeConfig;
    const cost = targetCfg.compostCost;
    if (this.budget < cost) {
      return {
        success: false,
        message: `Presupuesto insuficiente para compost (${formatCOP(cost, { withCurrency: true })} requeridos)`
      };
    }

    this.budget -= cost;
    this.economy.compostExpenses += cost;
    this.compostApplications += 1;

    const targets = plotId
      ? [this.plots[plotId]]
      : Object.values(this.plots);

    for (const plot of targets) {
      const pCfg = this._getPlotModeConfig(plot);
      applyCompostEffectsToPlot(plot, pCfg);
      if (plot.isPlanted) {
        const { projectedKg } = calculateProjectedYield(plot, pCfg);
        plot.yieldKg = projectedKg;
      }
      syncPlotStageAndVisual(plot);
    }

    this._recomputeFarmSoilQuality();

    const scopeLabel = plotId ? this.plots[plotId].name : 'toda la finca';
    const costText = cost > 0 ? ` (-${formatCOP(cost)} COP)` : ' (compostera propia, sin costo)';
    const msg = `Compost orgánico aplicado en ${scopeLabel}${costText}. Fertilidad del suelo: ${this.soilQuality}%`;
    this._recordEvent(`Día ${this.day}: ${msg}`);

    return {
      success: true,
      message: msg,
      soilQuality: this.soilQuality,
      fertility: this.soilQuality,
      state: this.getState()
    };
  }

  /**
   * Devuelve la lectura del sensor virtual para una parcela o la parcela activa.
   * @param {string} [plotId]
   */
  getSensorReading(plotId) {
    const targetId = plotId && this.plots[plotId] ? plotId : this.activePlotId;
    const telemetry = computeSensorTelemetry(
      this.plots,
      this.modeConfig,
      this.autoIrrigationEnabled,
      this.lastAutoAction
    );
    return {
      enabled: telemetry.enabled,
      sensorActiveLabel: telemetry.sensorActiveLabel,
      reading: telemetry.readings[targetId] || null,
      allReadings: telemetry.readings
    };
  }

  /**
   * Devuelve una copia inmutable y completa del estado actual de la finca.
   */
  getState() {
    if (this.rowMode && this.budget >= this.initialBudget + 100000 && this.harvestedTotalKg > 0) this.goalReached = true;
    const plotList = Object.values(this.plots);
    const activePlot = this.plots[this.activePlotId] || plotList[0];
    const plantedPlots = plotList.filter((p) => p.isPlanted);

    const averageMoisture = Math.round(
      plotList.reduce((acc, p) => acc + p.moisture, 0) / plotList.length
    );

    const cropHealth = plantedPlots.length > 0
      ? Math.round(plantedPlots.reduce((acc, p) => acc + p.health, 0) / plantedPlots.length)
      : activePlot.health;

    const totalExpenses = this._getTotalExpenses();
    const netProfit = this.economy.totalRevenue - totalExpenses;

    const sensor = computeSensorTelemetry(
      this.plots,
      this.modeConfig,
      this.autoIrrigationEnabled,
      this.lastAutoAction,
      this.autoIrrigationThreshold
    );

    const activeCfg = this._getPlotModeConfig(activePlot);
    const availableActions = {
      canPrepare: !activePlot.isPlanted && !activePlot.isPrepared,
      canPlant: !activePlot.isPlanted && (!this.requirePreparation || activePlot.isPrepared) && (() => {
        if (this.selectedSeedId === SEED_VARIETIES.OWN_HARVEST.id) return this.ownSeedInventory > 0;
        if (this.selectedSeedId === SEED_VARIETIES.NATIVE_COMMUNITY.id) return this.nativeSeedInventory > 0;
        if (this.selectedSeedId === SEED_VARIETIES.COMMERCIAL_CERTIFIED.id) return this.commercialSeedInventory > 0;
        return false;
      })(),
      canIrrigate:
        this.waterReserve >= activeCfg.waterPerIrrigation &&
        (this.budget >= activeCfg.irrigationCost ||
          this.mode === SIMULATION_MODES.SUBSISTENCE ||
          activeCfg.id === SIMULATION_MODES.SUBSISTENCE),
      canHarvest:
        activePlot.isPlanted &&
        (activePlot.daysGrown >= activePlot.daysToMature || activePlot.isWithered),
      canCompost: this.rowMode ? fertilizerAdvice(activePlot, activeCfg.id, this.fertilizerStock).canApply && this.farmerEnergy >= fertilizerAdvice(activePlot, activeCfg.id, this.fertilizerStock).energy : this.budget >= activeCfg.compostCost,
      canRefillWater:
        this.waterReserve < this.maxWater && this.budget >= this.modeConfig.waterRefillCost,
      canToggleAutoIrrigation: Boolean(this.modeConfig.supportsAutoIrrigation)
    };

    return {
      mode: this.mode,
      modeName: this.modeConfig.name,
      modeShortName: this.modeConfig.shortName,
      modeBadge: this.modeConfig.badge,
      modeDescription: this.modeConfig.description,
      activePlotMode: activeCfg.id,
      activePlotModeName: activeCfg.shortName,
      day: this.day,
      activePlotId: this.activePlotId,
      goal: this.rowMode ? { target: this.initialBudget + 100000, current: this.budget, progress: Math.max(0, Math.min(1, (this.budget - this.initialBudget) / 100000)), complete: this.goalReached } : null,
      budget: this.budget,
      waterReserve: this.waterReserve,
      maxWater: this.maxWater,
      waterConsumed: this.waterConsumed,
      waterConsumptionPerIrrigation: activeCfg.waterPerIrrigation,
      soilQuality: this.soilQuality,
      fertility: this.soilQuality,
      moisture: activePlot.moisture,
      averageMoisture,
      cropHealth,
      harvestedTotalKg: this.harvestedTotalKg,
      seedCost: activeCfg.seedCost,
      irrigationCost: activeCfg.irrigationCost,
      compostCost: activeCfg.compostCost,
      evaporationRate: calculateDailyEvaporation(activeCfg, activePlot),
      autoIrrigationEnabled: this.autoIrrigationEnabled,
      autoIrrigationThreshold: this.autoIrrigationThreshold,
      requirePreparation: Boolean(this.requirePreparation),
      dailyLog: this.dailyLog.map((d) => ({ ...d })),
      autoIrrigationsTriggered: this.autoIrrigationsTriggered,
      compostApplications: this.compostApplications,
      availableActions,
      sensor,
      farmerEnergy: this.farmerEnergy,
      maxFarmerEnergy: this.maxFarmerEnergy,
      restAvailability: this.getRestAvailability(),
      selectedSeedId: this.selectedSeedId,
      ownSeedInventory: this.ownSeedInventory,
      nativeSeedInventory: this.nativeSeedInventory,
      commercialSeedInventory: this.commercialSeedInventory,
      compostBagsInventory: this.rowMode ? this.fertilizerStock.compost : this.compostBagsInventory,
      fertilizerStock: { ...this.fertilizerStock },
      cropResidues: this.cropResidues,
      compostBatch: this.compostBatch ? { ...this.compostBatch, ready: this.day >= this.compostBatch.readyDay } : null,
      currentWeather: this.currentWeather ? { ...this.currentWeather } : null,
      economy: {
        initialBudget: this.initialBudget,
        currentBudget: this.budget,
        totalRevenue: this.economy.totalRevenue,
        totalExpenses,
        netProfit,
        ...this.economy
      },
      lastHarvest: this.lastHarvest ? JSON.parse(JSON.stringify(this.lastHarvest)) : null,
      harvestHistory: JSON.parse(JSON.stringify(this.harvestHistory)),
      recentEvents: [...this.recentEvents],
      disclaimer: EDUCATIONAL_DISCLAIMER,
      plots: Object.fromEntries(
        Object.entries(this.plots).map(([id, plot]) => [
          id,
          {
            ...JSON.parse(JSON.stringify(plot)),
            rows: this.plotRows?.[id]?.map(row => ({ ...JSON.parse(JSON.stringify(row)), laborProfile: { ...this._getPlotModeConfig(row).laborProfile }, pestAction: getPestAction(row, this) })),
            selectedRow: plot.rowIndex,
            fertilizerAdvice: fertilizerAdvice(plot, this._getPlotModeConfig(plot).id, this.fertilizerStock),
            laborProfile: { ...this._getPlotModeConfig(plot).laborProfile },
            pestAction: getPestAction(plot, this)
          }
        ])
      )
    };
  }

  controlPests(plotId) {
    const plot = this.plots[plotId];
    if (!plot?.isPlanted || plot.isWithered) return { success: false, message: 'No hay un cultivo vivo que cuidar. Retira los restos si está marchito.' };
    if ((plot.pestPressure || 0) < 15) return { success: false, message: 'No hay un foco activo. Revisa de nuevo mañana.' };
    if (plot.pestTreatedDay === this.day) return { success: false, message: 'Ya atendiste este lote hoy. Deja actuar el control y revisa mañana.' };
    const action = getPestAction(plot, this);
    const required = action.energy;
    if (this.farmerEnergy < required) return { success: false, message: `Necesitas ${required} de energía. Recupera fuerzas en la casa rural.` };
    this.consumeFarmerEnergy(required);
    this.budget -= action.cost;
    this.economy.pestExpenses += action.cost;
    plot.pestPressure = Math.max(0, plot.pestPressure - action.reduction);
    plot.pestProtectionDays = action.protectionDays;
    plot.pestTreatedDay = this.day;
    plot.yieldKg = calculateProjectedYield(plot, this._getPlotModeConfig(plot)).projectedKg;
    const message = `${plot.name}: completaste ${action.label}. Plaga ${plot.pestPressure}%; protección ${action.protectionDays} días. -${required} energía${action.cost ? `; -${formatCOP(action.cost)} COP` : ''}. El daño anterior no se borra.`;
    this._recordEvent(`Día ${this.day}: ${message}`);
    return { success: true, plotId, message, state: this.getState() };
  }

  applyRowFertilizer(plotId) {
    const plot = this.plots[plotId];
    if (!plot) return { success: false, message: 'Surco no encontrado.' };
    const advice = fertilizerAdvice(plot, this._getPlotModeConfig(plot).id, this.fertilizerStock);
    if (!advice.canApply) return { success: false, message: advice.reason };
    if (this.farmerEnergy < advice.energy) return { success: false, message: `Necesitas ${advice.energy} de energía para repartir el abono.` };
    this.fertilizerStock[advice.stock]--;
    this.consumeFarmerEnergy(advice.energy);
    plot.fertilizer = { gain: advice.gain, remainingDays: advice.days, stock: advice.stock, appliedDay: this.day, washed: false };
    plot.compostCount++;
    this.compostApplications++;
    const message = `${plot.name}: ${advice.label} repartido. Mejora gradual durante ${advice.days} días; la lluvia fuerte reduce el aprovechamiento.`;
    this._recordEvent(`Día ${this.day}: ${message}`);
    return { success: true, message, state: this.getState() };
  }

  buyFertilizer(kind = 'compost') {
    const prices = { compost: 2500, nutrients: 4500 };
    if (!Object.hasOwn(prices, kind)) return { success: false, message: 'Tipo de abono no reconocido.' };
    const cost = prices[kind];
    if (!cost || this.budget < cost) return { success: false, message: 'No alcanza el presupuesto para esa dosis.' };
    this.budget -= cost;
    this.economy.compostExpenses += cost;
    this.fertilizerStock[kind]++;
    return { success: true, message: `Compraste una dosis de ${kind === 'compost' ? 'compost maduro' : 'nutrientes medidos'}.`, state: this.getState() };
  }

  /**
   * Compra semillas en el Centro de Acopio y las agrega al inventario del campesino.
   * @param {'native_community' | 'commercial_certified'} seedId
   * @param {number} [qty=1] Cantidad de paquetes a comprar
   */
  buySeeds(seedId, qty = 1) {
    const amount = Number(qty);
    if (!Number.isSafeInteger(amount) || amount < 1) return { success: false, message: 'La cantidad debe ser un número entero positivo.' };
    const seed = Object.values(SEED_VARIETIES).find(v => v.id === seedId);
    if (!seed) {
      return { success: false, message: 'Variedad de semilla no reconocida.' };
    }
    if (seed.id === SEED_VARIETIES.OWN_HARVEST.id) {
      return { success: false, message: 'Las semillas propias se obtienen al cosechar con alta calidad, no se compran.' };
    }

    const totalCost = seed.cost * amount;
    if (this.budget < totalCost) {
      return {
        success: false,
        message: `Fondos insuficientes. Necesitas ${formatCOP(totalCost, { withCurrency: true })} para ${amount} paquete(s) de ${seed.shortName}.`
      };
    }

    this.budget -= totalCost;
    this.economy.seedExpenses += totalCost;

    if (seed.id === SEED_VARIETIES.NATIVE_COMMUNITY.id) {
      this.nativeSeedInventory += amount;
    } else if (seed.id === SEED_VARIETIES.COMMERCIAL_CERTIFIED.id) {
      this.commercialSeedInventory += amount;
    }

    // Seleccionar automáticamente la semilla comprada
    this.selectedSeedId = seed.id;

    const msg = `Compraste ${amount} paquete(s) de ${seed.shortName} por ${formatCOP(totalCost, { withCurrency: true })}.`;
    this._recordEvent(`Día ${this.day}: ${msg}`);
    return { success: true, message: msg, state: this.getState() };
  }

  useComposter() {
    if (this.compostBatch) {
      if (this.day < this.compostBatch.readyDay) return { success: false, message: `Compost madurando: listo el día ${this.compostBatch.readyDay}.` };
      this.fertilizerStock.compost += 2;
      this.compostBatch = null;
      return { success: true, message: 'Recogiste 2 dosis de compost maduro. Llévalas al surco que lo necesite.', state: this.getState() };
    }
    if (this.cropResidues < 2) return { success: false, message: 'Necesitas 2 residuos de cosecha para preparar compost.' };
    this.cropResidues -= 2;
    this.compostBatch = { readyDay: this.day + 2 };
    return { success: true, message: `Mezclaste los residuos. El compost estará listo el día ${this.day + 2}.`, state: this.getState() };
  }

  trampleCrop(plotId, plantId, rowIndex = null) {
    const plot = rowIndex !== null && this.plotRows ? this.plotRows[plotId]?.[rowIndex] : this.plots[plotId];
    if (!plot?.isPlanted || plot.isWithered || !Number.isInteger(plantId) || plantId < 0) return { success: false };
    plot.trampledPlants ||= {};
    const hits = plot.trampledPlants[plantId] || 0;
    if (hits >= 3) return { success: false };
    plot.trampledPlants[plantId] = hits + 1;
    plot.health = Math.max(0, plot.health - 4);
    plot.yieldKg = calculateProjectedYield(plot, this._getPlotModeConfig(plot)).projectedKg;
    syncPlotStageAndVisual(plot);
    const message = hits === 2 ? 'Planta aplastada. Perdiste parte de la cosecha.' : 'Pisaste una planta. Camina entre las hileras para evitar daños.';
    this._recordEvent(`Día ${this.day}: ${plot.name}: ${message}`);
    return { success: true, message, plotId, state: this.getState() };
  }

  _getTotalExpenses() {
    return (
      this.economy.seedExpenses +
      this.economy.irrigationExpenses +
      this.economy.compostExpenses +
      this.economy.waterExpenses +
      (this.economy.pestExpenses || 0) +
      (this.economy.maintenanceExpenses || 0)
    );
  }

  _recomputeFarmSoilQuality() {
    const plotList = Object.values(this.plots);
    const avg =
      plotList.reduce((acc, p) => acc + p.fertility, 0) / plotList.length;
    this.soilQuality = Math.round(avg);
  }

  _recordEvent(entry) {
    this.recentEvents.unshift(entry);
    if (this.recentEvents.length > 6) {
      this.recentEvents.length = 6;
    }
  }

  _resolvePlotForPlant(plotId) {
    if (plotId) return this.plots[plotId] || null;
    const preferred = this.plots[this.activePlotId];
    if (preferred && !preferred.isPlanted) return preferred;
    const firstEmpty = Object.values(this.plots).find((p) => !p.isPlanted);
    return firstEmpty || preferred || Object.values(this.plots)[0];
  }

  _resolvePlotForHarvest(plotId) {
    if (plotId) return this.plots[plotId] || null;
    const all = Object.values(this.plots);
    const mature = all.find(
      (p) => p.isPlanted && (p.daysGrown >= p.daysToMature || p.visualState === 4)
    );
    if (mature) return mature;
    const preferred = this.plots[this.activePlotId];
    if (preferred && preferred.isPlanted) return preferred;
    const planted = all.find((p) => p.isPlanted);
    return planted || preferred || all[0];
  }
}

/**
 * Devuelve la instancia activa compartida del simulador (crea una si aún no existe).
 * @returns {FarmSimulation}
 */
export function getActiveSimulation() {
  if (!activeSimulationInstance) {
    activeSimulationInstance = new FarmSimulation(SIMULATION_MODES.PRECISION);
  }
  return activeSimulationInstance;
}

/**
 * Inicializa o reinicia la finca en una modalidad específica.
 * @param {'subsistence' | 'precision' | 'ecological'} [mode]
 */
export function initializeFarm(mode = SIMULATION_MODES.PRECISION) {
  return getActiveSimulation().initializeFarm(mode);
}

/**
 * Siembra una parcela en el simulador activo.
 * @param {string} [plotId]
 */
export function plant(plotId) {
  return getActiveSimulation().plant(plotId);
}

/**
 * Riega una parcela o el campo en el simulador activo.
 * @param {string} [plotId]
 */
export function irrigate(plotId) {
  return getActiveSimulation().irrigate(plotId);
}

/**
 * Avanza un día virtual en el simulador activo.
 */
export function advanceDay() {
  return getActiveSimulation().advanceDay();
}

/**
 * Cosecha una parcela lista en el simulador activo.
 * @param {string} [plotId]
 */
export function harvest(plotId) {
  return getActiveSimulation().harvest(plotId);
}

/**
 * Aplica compost orgánico en el simulador activo.
 * @param {string} [plotId]
 */
export function applyCompost(plotId) {
  return getActiveSimulation().applyCompost(plotId);
}

/**
 * Activa o desactiva el riego automático en modo Precisión.
 * @param {boolean} enabled
 */
export function setAutoIrrigation(enabled) {
  return getActiveSimulation().setAutoIrrigation(enabled);
}

/**
 * Recarga el tanque de agua de la finca.
 * @param {number} [liters]
 */
export function refillWater(liters) {
  return getActiveSimulation().refillWater(liters);
}

/**
 * Cambia la parcela enfocada para lectura y acciones rápidas.
 * @param {string} plotId
 */
export function setActivePlot(plotId) {
  return getActiveSimulation().setActivePlot(plotId);
}

/**
 * Consulta la telemetría del sensor virtual para una parcela.
 * @param {string} [plotId]
 */
export function getSensorReading(plotId) {
  return getActiveSimulation().getSensorReading(plotId);
}

/**
 * Obtiene el estado inmutable actual de la finca.
 */
export function getState() {
  return getActiveSimulation().getState();
}

/**
 * Ejecuta una demostración determinista y aislada de las tres modalidades
 * agrícolas con cultivo de lechuga para comparación educativa.
 * @returns {{ results: object[], disclaimer: string }}
 */
export function runModesComparisonDemo() {
  const results = [];

  // 1. Demostración Subsistencia (riego manual y menor presupuesto)
  const simSub = new FarmSimulation(SIMULATION_MODES.SUBSISTENCE, { registerAsActive: false });
  simSub.plant('plot_1');
  simSub.irrigate('plot_1');
  simSub.advanceDay('clear');
  simSub.advanceDay('clear');
  simSub.irrigate('plot_1');
  simSub.advanceDay('clear');
  let harvestSub = simSub.harvest('plot_1');
  if (!harvestSub.success || !harvestSub.report) {
    simSub.advanceDay('clear');
    harvestSub = simSub.harvest('plot_1');
  }
  const stateSub = simSub.getState();
  results.push({
    mode: stateSub.mode,
    modeName: stateSub.modeName,
    plotUsed: 'Parcela 1 (Lechuga Criolla)',
    daysSimulated: stateSub.day,
    waterConsumedL: stateSub.waterConsumed,
    finalMoisture: stateSub.plots.plot_1.moisture,
    finalFertility: stateSub.plots.plot_1.fertility,
    healthAtHarvest: harvestSub.report ? harvestSub.report.healthAtHarvest : 85,
    harvestKg: harvestSub.harvestKg,
    earnings: harvestSub.earnings,
    totalExpenses: stateSub.economy.totalExpenses,
    netProfit: stateSub.economy.netProfit,
    sustainabilityScore: harvestSub.report ? harvestSub.report.sustainabilityScore : 65,
    qualityGrade: harvestSub.report ? harvestSub.report.qualityGrade : 'Estándar',
    keyMechanism: 'Riego manual frecuente y desgaste gradual de fertilidad'
  });

  // 2. Demostración Precisión (sensor virtual + riego automático)
  const simPre = new FarmSimulation(SIMULATION_MODES.PRECISION, { registerAsActive: false });
  simPre.plant('plot_2');
  simPre.advanceDay('clear');
  simPre.advanceDay('clear'); // Humedad cae < 45% y el sensor IoT activa riego automático
  let harvestPre = simPre.harvest('plot_2');
  if (!harvestPre.success || !harvestPre.report) {
    simPre.advanceDay('clear');
    harvestPre = simPre.harvest('plot_2');
  }
  const statePre = simPre.getState();
  results.push({
    mode: statePre.mode,
    modeName: statePre.modeName,
    plotUsed: 'Parcela 2 (Lechuga Tecnificada)',
    daysSimulated: statePre.day,
    waterConsumedL: statePre.waterConsumed,
    finalMoisture: statePre.plots.plot_2.moisture,
    finalFertility: statePre.plots.plot_2.fertility,
    healthAtHarvest: harvestPre.report ? harvestPre.report.healthAtHarvest : 90,
    harvestKg: harvestPre.harvestKg,
    earnings: harvestPre.earnings,
    totalExpenses: statePre.economy.totalExpenses,
    netProfit: statePre.economy.netProfit,
    sustainabilityScore: harvestPre.report ? harvestPre.report.sustainabilityScore : 85,
    qualityGrade: harvestPre.report ? harvestPre.report.qualityGrade : 'Óptima (A)',
    autoIrrigationsTriggered: statePre.autoIrrigationsTriggered,
    keyMechanism: 'Sensor IoT detecta déficit y dispara micro-riego automático'
  });

  // 3. Demostración Ecológica (compostaje + conservación hídrica y de fertilidad)
  const simEco = new FarmSimulation(SIMULATION_MODES.ECOLOGICAL, { registerAsActive: false });
  simEco.plant('plot_3');
  simEco.applyCompost('plot_3');
  simEco.advanceDay('clear');
  simEco.advanceDay('clear');
  simEco.irrigate('plot_3');
  simEco.advanceDay('clear');
  let harvestEco = simEco.harvest('plot_3');
  if (!harvestEco.success || !harvestEco.report) {
    simEco.advanceDay('clear');
    harvestEco = simEco.harvest('plot_3');
  }
  const stateEco = simEco.getState();
  results.push({
    mode: stateEco.mode,
    modeName: stateEco.modeName,
    plotUsed: 'Parcela 3 (Lechuga Orgánica)',
    daysSimulated: stateEco.day,
    waterConsumedL: stateEco.waterConsumed,
    finalMoisture: stateEco.plots.plot_3.moisture,
    finalFertility: stateEco.plots.plot_3.fertility,
    healthAtHarvest: harvestEco.report ? harvestEco.report.healthAtHarvest : 92,
    harvestKg: harvestEco.harvestKg,
    earnings: harvestEco.earnings,
    totalExpenses: stateEco.economy.totalExpenses,
    netProfit: stateEco.economy.netProfit,
    sustainabilityScore: harvestEco.report ? harvestEco.report.sustainabilityScore : 90,
    qualityGrade: harvestEco.report ? harvestEco.report.qualityGrade : 'Óptima (A+)',
    compostApplications: stateEco.compostApplications,
    keyMechanism: 'Compostaje orgánico conserva fertilidad, reduce evaporación y da prima ecológica'
  });

  return {
    results,
    disclaimer: EDUCATIONAL_DISCLAIMER
  };
}
