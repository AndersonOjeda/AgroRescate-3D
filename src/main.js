import * as THREE from 'three';
import { createScene } from './core/scene.js';
import { createRenderer } from './core/renderer.js';
import { createCamera } from './core/camera.js';
import { GameLoop } from './core/gameLoop.js';
import { PlayerController } from './player/playerController.js';
import { PhysicsWorld } from './physics/physicsWorld.js';
import { TriggerSystem } from './systems/triggerSystem.js';
import { ParticleSystem } from './systems/particleSystem.js';
import { AudioSystem } from './systems/audioSystem.js';
import { SkySystem } from './systems/skySystem.js';
import { WeatherSystem } from './systems/weatherSystem.js';
import { WildlifeSystem } from './systems/wildlifeSystem.js';
import { InteractionSystem } from './systems/interactionSystem.js';
import { FarmLoader, collectGlbSceneObstacles } from './world/farmLoader.js';
import { createNaturalHorizon } from './world/landscapeEnhancer.js';
import { MultimediaStation } from './world/multimediaStation.js';
import { GuideChicken } from './world/guideChicken.js';
import { analyzeFarmWithRudyAI } from './ai/rudyAdvisor.js';
import { FarmAdapter } from './integration/farmAdapter.js';
import { HUD } from './ui/hud.js';
import { DebugGUI } from './ui/debugGui.js';
import { TouchControls } from './ui/touchControls.js';
import { MissionManager } from './gameplay/missionManager.js';
import { ResultsStore } from './gameplay/resultsStore.js';
import { GameModalsController } from './ui/gameModals.js';
import { PestVisualSystem } from './systems/pestVisualSystem.js';
import { updatePestPanel } from './ui/pestPanel.js';
import { organizeGameUI } from './ui/compactLayout.js';
import { CropPlot } from './world/cropPlot.js';
import { findTrampledPlant } from './gameplay/trampling.js';
import { WORK_START, WORK_END, isBedtime } from './gameplay/workSchedule.js';
import { withRestTransition } from './ui/restTransition.js';

/**
 * Punto de Entrada Principal de AgroRescate 3D
 */
async function bootstrap() {
  console.log('🌾 Iniciando AgroRescate 3D...');

  // 1. Elementos Base de Three.js
  const canvas = document.getElementById('webgl-canvas');
  const { scene, sunLight, hemiLight, ambientLight } = createScene();
  const camera = createCamera();
  const { renderer, handleResize } = createRenderer(canvas);
  const gameLoop = new GameLoop();

  window.addEventListener('resize', () => handleResize(camera));

  // 2. HUD e Interfaces
  const hud = new HUD({ collapsed: true });
  organizeGameUI(hud);
  hud.updateLoadingProgress(10, 'Inicializando motor 3D y sistemas...');

  // 3. Físicas con Cannon-es
  const physicsWorld = new PhysicsWorld(scene);

  // Crear cajas agrícolas físicas iniciales en el almacén
  physicsWorld.createCrate({ id: 'crate_1', x: 13, y: 1.0, z: -6, mass: 5, color: 0xd97706 });
  physicsWorld.createCrate({ id: 'crate_2', x: 13, y: 2.0, z: -6, mass: 5, color: 0xb45309 });
  physicsWorld.createCrate({ id: 'crate_3', x: 14, y: 1.0, z: -6, mass: 5, color: 0xd97706 });

  // 4. Sistemas de Cielo, Clima Atmosférico, Fauna y Audio
  const particleSystem = new ParticleSystem(scene);
  const audioSystem = new AudioSystem(camera);
  const skySystem = new SkySystem({ scene, sunLight, hemiLight, ambientLight });
  const weatherSystem = new WeatherSystem({ scene, camera, sunLight, hemiLight, ambientLight, particleSystem, audioSystem });
  const wildlifeSystem = new WildlifeSystem(scene);

  // 5. Triggers e Interacciones
  const triggerSystem = new TriggerSystem();
  const interactionSystem = new InteractionSystem();

  // 6. Navegación del Jugador y Controles Táctiles (Celulares/Tablets)
  const player = new PlayerController(camera, canvas, scene);
  player.onFootstep = () => {
    audioSystem.playFootstep();
    if (!['rain', 'storm'].includes(weatherSystem.targetWeather)) {
      particleSystem.emitFootstepDust(player.getPosition());
    }
  };

  const touchControls = new TouchControls({
    player,
    interactionSystem,
    onToggleCamera: () => {
      const mode = player.toggleCameraMode();
      hud.showToast(mode === 'orbit' ? '🎥 Cámara orbital libre' : '🧑‍🌾 Cámara en tercera persona', 'info', 1800);
    }
  });
  hud.onPromptTap = () => interactionSystem.triggerInteraction();
  interactionSystem.canInteract = () => !player._isAnyModalOpen();

  // 7. Adaptador del Simulador Agrícola, Misiones y Resultados
  const farmAdapter = new FarmAdapter();
  farmAdapter.simulation.enableRows();
  farmAdapter.setRequirePreparation(true);
  const missionManager = new MissionManager('precision');
  let victoryShown = false;
  const resultsStore = new ResultsStore(typeof localStorage !== 'undefined' ? localStorage : null);
  const modals = new GameModalsController({
    renderer,
    audioSystem,
    player,
    farmAdapter,
    missionManager,
    resultsStore,
    hud
  });
  hud.connectAdapter(farmAdapter);
  hud.renderMission(missionManager.getSnapshot(), 'Estado cosecha: En desarrollo');

  // 8. Carga del Escenario de la Finca (GLB o Procedural Fallback)
  const farmLoader = new FarmLoader(scene);
  const farmEnv = await farmLoader.loadFarm((percent, msg) => {
    hud.updateLoadingProgress(percent, msg);
  });
  createNaturalHorizon(scene);

  // Construir herramienta campesina detallada (azadón tradicional colombiano) para labores de labranza
  const createRusticHoeTool = () => {
    const group = new THREE.Group();
    group.name = 'player_hoe_tool';

    // 1. Mango de madera de guayabo pulido (1.20m de largo, con sutil veta y textura artesanal)
    const woodMat = new THREE.MeshLambertMaterial({ color: 0x92400e }); // Madera ámbar natural
    const gripWrapMat = new THREE.MeshLambertMaterial({ color: 0x451a03 }); // Encordado de cuero antideslizante
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.021, 1.20, 8), woodMat);
    handle.position.y = 0.28;
    handle.castShadow = true;
    group.add(handle);

    // Encordado/agarre de cuero en la zona donde toma la mano campesina
    const gripWrap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.22, 8), gripWrapMat);
    gripWrap.position.y = 0.12;
    gripWrap.castShadow = true;
    group.add(gripWrap);

    // Pomo o remate redondeado en el extremo inferior del mango
    const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.018, 0.04, 8), woodMat);
    pommel.position.y = -0.32;
    pommel.castShadow = true;
    group.add(pommel);

    // 2. Virola o casquillo de acero forjado en la unión superior
    const forgedIronMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.50,
      metalness: 0.70
    });
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.024, 0.08, 8), forgedIronMat);
    collar.position.y = 0.84;
    collar.castShadow = true;
    group.add(collar);

    // Cuña de fijación de madera en el ojo del azadón
    const wedge = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.02, 0.025), woodMat);
    wedge.position.set(0, 0.88, 0);
    group.add(wedge);

    // 3. Cuello forjado acodado ("cuello de cisne" característico de azadones andinos)
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.06, 0.12), forgedIronMat);
    neck.position.set(0, 0.85, 0.05);
    neck.rotation.x = -0.38;
    neck.castShadow = true;
    group.add(neck);

    // 4. Pala / Lámina del azadón con costilla de refuerzo y filo biselado brillante
    // Cuerpo principal forjado
    const bladeBody = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.014), forgedIronMat);
    bladeBody.position.set(0, 0.78, 0.12);
    bladeBody.rotation.x = 1.30;
    bladeBody.castShadow = true;
    group.add(bladeBody);

    // Costilla dorsal de refuerzo estructural en la espalda de la lámina
    const bladeRib = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.14, 0.012), forgedIronMat);
    bladeRib.position.set(0, 0.79, 0.115);
    bladeRib.rotation.x = 1.30;
    group.add(bladeRib);

    // Filo cortante biselado pulido (acero brillante afilado con lima de campo)
    const edgeBevelMat = new THREE.MeshStandardMaterial({
      color: 0xcfd8dc,
      roughness: 0.18,
      metalness: 0.88
    });
    const bladeEdge = new THREE.Mesh(new THREE.BoxGeometry(0.222, 0.03, 0.008), edgeBevelMat);
    bladeEdge.position.set(0, 0.71, 0.14);
    bladeEdge.rotation.x = 1.30;
    bladeEdge.castShadow = true;
    group.add(bladeEdge);

    // Pátina ligera de tierra en el borde de corte
    const soilPatinaMat = new THREE.MeshLambertMaterial({ color: 0x3d2314, transparent: true, opacity: 0.55 });
    const soilPatina = new THREE.Mesh(new THREE.BoxGeometry(0.224, 0.02, 0.010), soilPatinaMat);
    soilPatina.position.set(0, 0.72, 0.138);
    soilPatina.rotation.x = 1.30;
    group.add(soilPatina);

    // Orientación natural ergonómica empuñada por la mano campesina
    group.rotation.set(-1.18, 0.12, -0.22);
    group.scale.setScalar(0.85);
    return group;
  };
  player.setHoeTool(createRusticHoeTool());

  // Vincular las parcelas visuales con el adaptador agrícola (procedural o nodos de etapa en finca.glb)
  if (farmEnv && farmEnv.cropPlots) {
    for (const [plotId, plotInstance] of Object.entries(farmEnv.cropPlots)) {
      farmAdapter.registerCropPlotVisual(plotId, plotInstance);
    }
  } else if (farmEnv?.type === 'glb' && farmEnv.root) {
    const createGlbPlotVisual = (zonePrefix) => {
      const stages = [1, 2, 3]
        .map((n) => farmEnv.root.getObjectByName(`cultivo_${zonePrefix}_etapa_${n}`))
        .filter(Boolean);
      if (stages.length === 0) return null;

      // Clonar materiales propios para poder tintar en marchito sin afectar árboles/pasto
      const stageMeshes = [];
      stages.forEach((stageObj) => {
        stageObj.traverse((node) => {
          if (node.isMesh && node.material) {
            node.material = node.material.clone();
            const originalColor = node.material.color ? node.material.color.clone() : null;
            stageMeshes.push({ node, originalColor, stageObj });
          }
        });
      });

      return {
        setPestPressure(pressure) {
          const tint = new THREE.Color(0x9a762e);
          stageMeshes.forEach(({ node, originalColor }) => {
            if (node.material?.color && originalColor && stages[0]?.scale.y !== 0.65) {
              node.material.color.copy(originalColor).lerp(tint, Math.min(0.6, (pressure || 0) / 150));
            }
          });
        },
        setVisualState(visualState) {
          const [s1, s2, s3] = stages;
          if (s1) s1.visible = visualState >= 1;
          if (s2) s2.visible = visualState >= 2;
          if (s3) s3.visible = visualState === 3;

          const isWithered = visualState === 4;
          stageMeshes.forEach(({ node, originalColor }) => {
            if (node.material?.color && originalColor) {
              if (isWithered) {
                node.material.color.setHex(0x785338);
              } else {
                node.material.color.copy(originalColor);
              }
            }
          });
          stages.forEach((st) => {
            if (st) st.scale.y = isWithered ? 0.65 : 1.0;
          });
        }
      };
    };

    const glbPlotMap = {
      plot_1: 'subsistencia',
      plot_2: 'precision',
      plot_3: 'ecologica'
    };
    for (const [plotId, zonePrefix] of Object.entries(glbPlotMap)) {
      const visual = createGlbPlotVisual(zonePrefix);
      if (visual) {
        farmAdapter.registerCropPlotVisual(plotId, visual);
      }
    }

    // Adaptabilidad visual dinámica de la finca según modalidad elegida (sin nuevos mapas GLB)
    const syncEnvironmentModeElements = (mode) => {
      const isSub = mode === 'subsistence';
      const isPre = mode === 'precision';
      const isEco = mode === 'ecological';

      // Sensores y paneles IoT
      const iotElements = ['sensor_humedad', 'sensor_humedad_display', 'sensor_humedad_led', 'panel_solar', 'panel_solar_base'];
      iotElements.forEach(name => {
        const obj = farmEnv.root.getObjectByName(name);
        if (obj) obj.visible = isPre || mode === 'integrated';
      });

      // Elementos rústicos tradicionales
      const subElements = ['espantapajaros_poste', 'espantapajaros_brazos', 'espantapajaros_camisa', 'espantapajaros_cabeza', 'espantapajaros_sombrero'];
      subElements.forEach(name => {
        const obj = farmEnv.root.getObjectByName(name);
        if (obj) obj.visible = isSub || isEco || mode === 'integrated';
      });
    };

    farmAdapter.on('stateChange', ({ state }) => {
      if (state && state.mode) syncEnvironmentModeElements(state.mode);
    });
    syncEnvironmentModeElements(farmAdapter.simulation.mode);
  }

  // Vincular audio posicional al mesh de la bomba de agua
  const glbPumpMesh = farmEnv?.namedObjects?.get('bomba_agua');
  if (farmEnv && (farmEnv.waterPumpMesh || glbPumpMesh)) {
    audioSystem.attachPositionalWater(farmEnv.waterPumpMesh || glbPumpMesh);
  }

  // Cargar coordenadas interactivas reales del modelo GLB si está activo
  let interactivos = null;
  let cropCoordinates = [];
  if (farmEnv?.type === 'glb') {
    try {
      const resp = await fetch('/models/finca.interactivos.json');
      if (resp.ok) {
        const json = await resp.json();
        cropCoordinates = json.cultivos || [];
        interactivos = json?.interactivos || null;
      }
    } catch (err) {
      console.warn('[Main] No se pudo cargar finca.interactivos.json:', err.message);
    }
  }

  const isGlb = farmEnv?.type === 'glb';
  if (isGlb && farmEnv.root) {
    // Ajustar límites y colisiones de obstáculos al escenario finca.glb (sin usar las cajas del modo procedural)
    farmEnv.root.updateMatrixWorld(true);
    const fenceBounds = new THREE.Box3();
    farmEnv.root.traverse((child) => {
      if (child.name?.startsWith('Farm_Fence')) {
        fenceBounds.expandByObject(child);
      }
    });
    if (!fenceBounds.isEmpty()) {
      const margin = 0.7;
      player.bounds = {
        minX: fenceBounds.min.x + margin,
        maxX: fenceBounds.max.x - margin,
        minZ: fenceBounds.min.z + margin,
        maxZ: fenceBounds.max.z - margin
      };
    } else {
      player.bounds = { minX: -19.4, maxX: 22.6, minZ: -22.0, maxZ: 18.2 };
    }

    const glbObstacles = collectGlbSceneObstacles(farmEnv.root);
    // Colapsar las ~95 vallas perimetrales Farm_Fence* en 4 muros AABB para reducir carga de Cannon-es sin perder bloqueo
    const mergedObstacles = glbObstacles.filter((obs) => !/^Farm_Fence/i.test(obs.id));
    if (!fenceBounds.isEmpty()) {
      mergedObstacles.push(
        { id: 'fence_north', type: 'box', minX: fenceBounds.min.x, maxX: fenceBounds.max.x, minZ: fenceBounds.min.z, maxZ: fenceBounds.min.z + 0.5, height: 1.5 },
        { id: 'fence_south', type: 'box', minX: fenceBounds.min.x, maxX: fenceBounds.max.x, minZ: fenceBounds.max.z - 0.5, maxZ: fenceBounds.max.z, height: 1.5 },
        { id: 'fence_west', type: 'box', minX: fenceBounds.min.x, maxX: fenceBounds.min.x + 0.5, minZ: fenceBounds.min.z, maxZ: fenceBounds.max.z, height: 1.5 },
        { id: 'fence_east', type: 'box', minX: fenceBounds.max.x - 0.5, maxX: fenceBounds.max.x, minZ: fenceBounds.min.z, maxZ: fenceBounds.max.z, height: 1.5 }
      );
    }
    mergedObstacles.push(...(farmEnv.obstacles || []));
    player.setObstacles(mergedObstacles, player.bounds);
    physicsWorld.setObstacles(mergedObstacles);
  } else if (farmEnv?.obstacles) {
    player.setObstacles(farmEnv.obstacles, farmEnv.bounds);
    physicsWorld.setObstacles(farmEnv.obstacles);
  }

  // Gallina guía ("Rudy") en el patio central frente al inicio del jugador
  const guideChicken = new GuideChicken(scene, {
    position: { x: 2.0, y: 0, z: -4.2 }
  });
  player.addObstacle(guideChicken.getCollisionObstacle());

  const toVecObj = (arr, fallback) =>
    Array.isArray(arr) ? { x: arr[0], y: arr[1] ?? 0, z: arr[2] } : fallback;

  const sceneCoords = isGlb
    ? {
        pump: toVecObj(interactivos?.bomba_agua?.posicion, { x: 6.5, y: 0, z: 15.6 }),
        sensor: toVecObj(interactivos?.sensor_humedad?.posicion, { x: -4, y: 0, z: -5 }),
        compost: toVecObj(interactivos?.compostera?.posicion, { x: -4.6, y: 0, z: 15.1 }),
        warehouse: toVecObj(
          interactivos?.almacen?.acceso_three || interactivos?.almacen?.posicion,
          { x: 14.0, y: 0, z: 5.2 }
        ),
        warehouseBounds: { min: [10.5, 0, 3.8], max: [20.2, 4.0, 14.8] },
        plotRadius: 7.0,
        plotInteractDist: 7.2,
        emitterSpread: 3.4,
        plots: [
          {
            id: 'plot_1',
            name: 'Parcela 1 — Subsistencia',
            ...toVecObj(interactivos?.parcela_subsistencia?.posicion, { x: 10, y: 0, z: -10 })
          },
          {
            id: 'plot_2',
            name: 'Parcela 2 — Precisión',
            ...toVecObj(interactivos?.parcela_precision?.posicion, { x: -10, y: 0, z: -10 })
          },
          {
            id: 'plot_3',
            name: 'Parcela 3 — Ecológica',
            ...toVecObj(interactivos?.parcela_ecologica?.posicion, { x: -10, y: 0, z: 10 })
          }
        ]
      }
    : {
        pump: { x: -3, y: 0, z: -3 },
        sensor: { x: 0, y: 0, z: 10.5 },
        compost: { x: 14, y: 0, z: 1 },
        warehouse: { x: 12, y: 0, z: -7 },
        warehouseBounds: { min: [8.5, 0, -11.5], max: [15.5, 4.0, -4.5] },
        plotRadius: 4.5,
        plotInteractDist: 4.2,
        emitterSpread: 1.5,
        plots: [
          { id: 'plot_1', name: 'Parcela 1 — Subsistencia', x: -12, y: 0, z: 8 },
          { id: 'plot_2', name: 'Parcela 2 — Precisión', x: 0, y: 0, z: 14 },
          { id: 'plot_3', name: 'Parcela 3 — Ecológica', x: 12, y: 0, z: 8 }
        ]
      };

  const pestVisuals = new PestVisualSystem(scene, sceneCoords.plots, sceneCoords.emitterSpread);
  // Alinear emisores de partículas de riego con las coordenadas reales de las parcelas
  particleSystem.setEmitters(
    sceneCoords.plots.map((p) => ({ x: p.x, y: 1.4, z: p.z })),
    sceneCoords.emitterSpread
  );

  // Sincronizar estado inicial del simulador con el HUD y los modelos 3D
  if (isGlb) {
    for (const [index, plot] of sceneCoords.plots.entries()) {
      const prefix = ['subsistencia', 'precision', 'ecologica'][index];
      for (let stage = 1; stage <= 3; stage++) {
        const original = farmEnv.root.getObjectByName(`cultivo_${prefix}_etapa_${stage}`);
        if (original) original.visible = false;
      }
      const visual = new CropPlot(scene, { id: plot.id, nombre: plot.name, x: plot.x, z: plot.z, width: 12.5, depth: 12.5, filas: 5, columnas: index === 2 ? 6 : 5, modo: ['subsistence', 'precision', 'ecological'][index] });
      farmEnv.cropPlots ||= {};
      farmEnv.cropPlots[plot.id] = visual;
      farmAdapter.registerCropPlotVisual(plot.id, visual);
    }
  }
  // Camas elevadas transitables con subida automática y marcha cuidadosa.
  const bedObstacles = sceneCoords.plots.map(plot => {
    const visual = farmEnv.cropPlots?.[plot.id];
    const halfX = isGlb ? 6.5 : (visual?.width || 7) / 2 + 0.15;
    const halfZ = isGlb ? 6.5 : (visual?.depth || 7) / 2 + 0.15;
    return { id: `bed_${plot.id}`, walkable: true, type: 'box', minX: plot.x - halfX, maxX: plot.x + halfX, minZ: plot.z - halfZ, maxZ: plot.z + halfZ, height: 0.3 };
  });
  for (const obstacle of bedObstacles) player.addObstacle(obstacle);
  const cropFootprints = sceneCoords.plots.flatMap((plot, plotIndex) => {
    const visual = farmEnv.cropPlots?.[plot.id];
    const positions = !visual?.plants && isGlb
      ? cropCoordinates.filter(c => c.parcela === ['parcela_subsistencia', 'parcela_precision', 'parcela_ecologica'][plotIndex]).flatMap(c => c.posiciones.map(a => ({ x: a[0], z: a[2] })))
      : (visual?.plants || []).map(plant => ({ x: visual.position.x + plant.group.position.x, z: visual.position.z + plant.group.position.z }));
    return positions.map((position, index) => ({ ...position, plotId: plot.id, index: index % (visual?.cols || 5), rowIndex: Math.floor(index / (visual?.cols || 5)), lastHit: -Infinity }));
  });
  const flattenedMaterial = new THREE.MeshLambertMaterial({ color: 0x756334, side: THREE.DoubleSide });
  const flattenedGeometry = new THREE.CircleGeometry(0.23, 7);
  const updateTrampleMarks = state => {
    for (const point of cropFootprints) {
      const hits = state.plots[point.plotId]?.rows?.[point.rowIndex]?.trampledPlants?.[point.index] || 0;
      if (hits && !point.mark) {
        point.mark = new THREE.Mesh(flattenedGeometry, flattenedMaterial);
        point.mark.rotation.x = -Math.PI / 2;
        point.mark.position.set(point.x, 0.32, point.z);
        scene.add(point.mark);
      }
      if (point.mark) { point.mark.visible = hits > 0; point.mark.scale.setScalar(0.5 + hits * 0.2); }
    }
  };
  const workTarget = plot => {
    const position = player.getPosition();
    return cropFootprints.filter(p => p.plotId === plot.id && p.rowIndex === farmAdapter.simulation.plots[plot.id].rowIndex).sort((a, b) => Math.hypot(a.x - position.x, a.z - position.z) - Math.hypot(b.x - position.x, b.z - position.z))[0] || plot;
  };
  physicsWorld.setObstacles(player.obstacles.filter(obstacle => obstacle.id !== 'guide_chicken'));
  player._resolvePenetration();
  const initialState = await farmAdapter.getState();
  farmAdapter.syncVisuals(initialState);
  hud.updateFarmState(initialState);
  pestVisuals.sync(initialState);
  updatePestPanel(initialState);
  if (typeof initialState.farmerEnergy === 'number') {
    player.setFatigueFromEnergy(initialState.farmerEnergy);
  }
  if (initialState.currentWeather?.id) {
    weatherSystem.setWeather(initialState.currentWeather.id, true);
  }

  // 9. CONFIGURACIÓN DE TRIGGERS
  // A. Trigger Radial: Alrededor de la Bomba de Agua (Vector3.distanceTo)
  triggerSystem.addRadialTrigger({
    id: 'radial_water_pump',
    name: 'Zona: Bomba y Tanque de Agua',
    center: { x: sceneCoords.pump.x, y: 0, z: sceneCoords.pump.z },
    radius: 4.5,
    onEnter: () => {
      hud.setZone('Bomba y Tanque de Agua');
      hud.showToast('📍 Te has acercado a la estación de bombeo', 'info', 2500);
    },
    onExit: () => {
      hud.setZone('Patio Central');
    }
  });

  // B. Trigger AABB: Almacén de Cosecha (THREE.Box3) con onEnter, onStay y onExit
  triggerSystem.addAABBTrigger({
    id: 'aabb_warehouse',
    name: 'Zona: Almacén y Centro de Cosecha',
    min: sceneCoords.warehouseBounds.min,
    max: sceneCoords.warehouseBounds.max,
    onEnter: () => {
      hud.setZone('Almacén de Cosecha');
      if (modals.pendingWarehouseDelivery) {
        modals.pendingWarehouseDelivery = false;
        modals.recordDecision('Cosecha entregada en el almacén');
        missionManager.handleEvent({ type: 'visitedWarehouse' });
        hud.renderMission(missionManager.getSnapshot(), 'Estado cosecha: Entregada en almacén');
        audioSystem.playGameComplete();
        hud.showToast('🏆 ¡Cosecha entregada en el almacén! Consulta tus resultados.', 'success', 4200);
        setTimeout(() => modals.showResults(), 650);
      } else {
        hud.showToast('📦 Has entrado al área de almacenamiento de cosecha', 'success', 3000);
      }
    },
    onStay: () => {
      if (modals.pendingWarehouseDelivery) {
        modals.pendingWarehouseDelivery = false;
        missionManager.handleEvent({ type: 'visitedWarehouse' });
        hud.renderMission(missionManager.getSnapshot(), 'Estado cosecha: Entregada en almacén');
      }
    },
    onExit: () => {
      hud.setZone('Patio Central');
    }
  });

  // C. Triggers Radiales para cada Parcela
  const plotsData = sceneCoords.plots;

  plotsData.forEach(p => {
    triggerSystem.addRadialTrigger({
      id: `trigger_${p.id}`,
      name: `Zona: ${p.name}`,
      center: { x: p.x, y: 0, z: p.z },
      radius: sceneCoords.plotRadius,
      onEnter: () => {
        hud.setZone(p.name);
        if (missionManager.handleEvent({ type: 'enteredPlot', plotId: p.id })) {
          hud.renderMission(missionManager.getSnapshot());
        }
      },
      onExit: () => {
        hud.setZone('Patio Central');
      }
    });
  });

  // 10. CONFIGURACIÓN DE INTERACCIONES CENTRALIZADAS [TECLA E]
  const PLOT_EMITTER_INDEX = { plot_1: 0, plot_2: 1, plot_3: 2 };
  const PUMP_TICK_SECONDS = 0.5;
  let isPumpSprayingManually = false;
  let irrigationBurstTimer = null;
  let pumpTickAcc = 0;
  let pumpStepPending = false;
  let pumpSessionMoistureGain = 0;
  let pumpSessionWaterUsedL = 0;
  let pumpSessionMissionCounted = false;
  let autoIoTActivePlotId = null;
  let autoIoTTickAcc = 0;
  let autoIoTCheckAcc = 0;
  let autoIoTStepPending = false;
  let autoIoTMoistureGain = 0;
  let autoIoTWaterUsedL = 0;
  let autoIoTTargetMoisture = 65;

  const mapPlotIdsToEmitters = (plotIds) => {
    if (!Array.isArray(plotIds) || plotIds.length === 0) return null;
    const indices = plotIds
      .map((id) => PLOT_EMITTER_INDEX[id])
      .filter((idx) => Number.isInteger(idx));
    return indices.length > 0 ? indices : null;
  };

  const stopAutoIoTIrrigation = async (toastMessage = null, toastType = 'info') => {
    const finishedPlotId = autoIoTActivePlotId;
    const gain = autoIoTMoistureGain;
    const waterL = autoIoTWaterUsedL;

    autoIoTActivePlotId = null;
    autoIoTTickAcc = 0;
    autoIoTMoistureGain = 0;
    autoIoTWaterUsedL = 0;

    if (!isPumpSprayingManually && !irrigationBurstTimer) {
      particleSystem.setSpraying(false);
      audioSystem.setWaterSound(false);
    }

    if (finishedPlotId && (waterL > 0 || gain > 0)) {
      const summary = await farmAdapter.recordAutoIrrigationSession([finishedPlotId], gain, waterL);
      if (summary) {
        modals.recordDecision(summary);
      }
      missionManager.handleEvent({ type: 'irrigated' });
      hud.renderMission(missionManager.getSnapshot());
    }

    if (toastMessage) {
      hud.showToast(toastMessage, toastType);
    }
  };

  const checkAndStartAutoIoT = async () => {
    if (isPumpSprayingManually || autoIoTActivePlotId || autoIoTStepPending) return;
    const needingIds = farmAdapter.getPlotsNeedingRealtimeAutoIrrigation();
    if (!needingIds || needingIds.length === 0) return;

    const st = await farmAdapter.getState();
    if (!st.autoIrrigationEnabled || st.waterReserve < 1) return;

    const pid = needingIds[0];
    const plot = st.plots?.[pid];
    if (!plot || !plot.isPlanted || plot.moisture >= st.autoIrrigationThreshold) return;

    if (irrigationBurstTimer) {
      clearTimeout(irrigationBurstTimer);
      irrigationBurstTimer = null;
    }

    autoIoTActivePlotId = pid;
    autoIoTTickAcc = 0;
    autoIoTMoistureGain = 0;
    autoIoTWaterUsedL = 0;
    autoIoTTargetMoisture = Math.min(85, st.autoIrrigationThreshold + 15);

    particleSystem.setSpraying(true, mapPlotIdsToEmitters([pid]));
    audioSystem.setWaterSound(true);
    hud.showToast(
      `📡 Sensor IoT: humedad baja en ${plot.name} (${plot.moisture}% < ${st.autoIrrigationThreshold}%) — activando micro-riego`,
      'info',
      2800
    );
  };

  const stopContinuousPump = (toastMessage = null, toastType = 'info') => {
    isPumpSprayingManually = false;
    pumpTickAcc = 0;
    particleSystem.setSpraying(false);
    audioSystem.setWaterSound(false);
    interactionSystem.updateActionText('interact_pump', 'Presiona E para activar sistema de riego');

    if (pumpSessionWaterUsedL > 0 || pumpSessionMoistureGain > 0) {
      const summary = farmAdapter.recordContinuousIrrigationSummary(
        pumpSessionMoistureGain,
        pumpSessionWaterUsedL
      );
      if (summary) {
        modals.recordDecision(summary);
      }
      if (!toastMessage) {
        toastMessage = `Riego detenido (+${pumpSessionMoistureGain}% humedad, -${pumpSessionWaterUsedL} L)`;
      }
    } else if (!toastMessage) {
      toastMessage = 'Riego detenido';
    }

    pumpSessionMoistureGain = 0;
    pumpSessionWaterUsedL = 0;
    pumpSessionMissionCounted = false;

    if (toastMessage) {
      hud.showToast(toastMessage, toastType);
    }
  };

  const triggerIrrigationSprayBurst = (durationMs = 3200, emitterIndices = null) => {
    if (isPumpSprayingManually) return;
    if (irrigationBurstTimer) {
      clearTimeout(irrigationBurstTimer);
      irrigationBurstTimer = null;
    }
    audioSystem.unlockAudio();
    particleSystem.setSpraying(true, emitterIndices);
    audioSystem.setWaterSound(true);

    irrigationBurstTimer = setTimeout(() => {
      irrigationBurstTimer = null;
      if (!isPumpSprayingManually) {
        particleSystem.setSpraying(false);
        audioSystem.setWaterSound(false);
      }
    }, durationMs);
  };

  // A. Bomba de Agua: Activar / Desactivar Riego Continuo
  interactionSystem.register({
    id: 'interact_pump',
    name: 'Bomba de Agua Hidráulica',
    position: { x: sceneCoords.pump.x, y: 0.5, z: sceneCoords.pump.z },
    actionText: 'Presiona E para activar sistema de riego',
    onInteract: async () => {
      audioSystem.playClick();
      if (irrigationBurstTimer) {
        clearTimeout(irrigationBurstTimer);
        irrigationBurstTimer = null;
      }

      if (isPumpSprayingManually) {
        stopContinuousPump(null, 'info');
        return;
      }

      if (autoIoTActivePlotId) {
        await stopAutoIoTIrrigation();
      }

      const check = farmAdapter.canStartContinuousIrrigation();
      if (!check.canStart) {
        hud.showToast(check.message, check.reason === 'all_full' ? 'info' : 'warning');
        return;
      }

      audioSystem.unlockAudio();
      isPumpSprayingManually = true;
      pumpTickAcc = 0;
      pumpSessionMoistureGain = 0;
      pumpSessionWaterUsedL = 0;
      pumpSessionMissionCounted = false;
      particleSystem.setSpraying(true, mapPlotIdsToEmitters(check.targetPlotIds));
      audioSystem.setWaterSound(true);
      interactionSystem.updateActionText('interact_pump', 'Presiona E para apagar sistema de riego');
      hud.showToast('🚿 Riego continuo activado: la humedad subirá mientras permanezca encendido', 'success');
      audioSystem.playSuccess();
    }
  });

  // B. Parcelas Agrícolas: Labranza, Siembra y Cosecha con Esfuerzo Físico Campesino (Hold [E])
  // Un campesino cansado tarda más en cada faena (la duración escala con la fatiga)
  const effortHold = (base) => Math.round(base * player.getEffortMultiplier() * 100) / 100;

  let fertilizerEquipped = false;
  const getPlotActionInfo = (plotState, plotName) => {
    if (fertilizerEquipped && plotState?.fertilizerAdvice) {
      const advice = plotState.fertilizerAdvice;
      return advice.canApply
        ? { actionText: `Mantén E: repartir ${advice.label} · 1 dosis · ${advice.energy} energía`, holdDuration: effortHold(advice.duration), energyCost: advice.energy, mode: 'fertilize' }
        : { actionText: advice.reason + ' · B: guardar abono', holdDuration: 0, energyCost: 0, mode: 'fertilizerUnavailable' };
    }
    if (plotState?.rowIndex !== undefined) plotName = plotState.name;
    if (!plotState) return { actionText: 'Acércate para interactuar', holdDuration: 0, energyCost: 0, mode: 'none' };
    const lp = plotState.laborProfile || {};
    if (!plotState.isPlanted && !plotState.isPrepared) {
      const e = lp.prepareEnergy ?? 20;
      const verb = lp.prepareVerb || 'labrar la tierra (azada)';
      return {
        actionText: `Mantén [E] para ${verb} en ${plotName} (-${e}⚡)`,
        holdDuration: effortHold(lp.prepareHoldSec ?? 1.8),
        energyCost: e,
        mode: 'prepare'
      };
    }
    if (!plotState.isPlanted) {
      const e = lp.plantEnergy ?? 15;
      const verb = lp.plantVerb || 'sembrar';
      return {
        actionText: `Mantén [E] para ${verb} ${plotState.cropName} (-${e}⚡)`,
        holdDuration: effortHold(lp.plantHoldSec ?? 1.4),
        energyCost: e,
        mode: 'plant'
      };
    }
    if (plotState.daysGrown >= plotState.daysToMature && plotState.visualState !== 4) {
      const e = lp.harvestEnergy ?? 15;
      const verb = lp.harvestVerb || 'cosechar';
      return {
        actionText: `Mantén [E] para ${verb} ${plotState.cropName} (${plotState.yieldKg} kg · -${e}⚡)`,
        holdDuration: effortHold(lp.harvestHoldSec ?? 1.6),
        energyCost: e,
        mode: 'harvest'
      };
    }
    if (plotState.visualState === 4) {
      return {
        actionText: `Mantén [E] para desyerbar cultivo marchito (-12⚡)`,
        holdDuration: effortHold(1.2),
        energyCost: 12,
        mode: 'clean'
      };
    }
    if ((plotState.pestPressure || 0) >= 15 && plotState.pestTreatedDay !== farmAdapter.simulation.day) {
      const action = plotState.pestAction;
      return { actionText: `Mantén E: ${action.label} (${plotState.pestPressure}%) · ${action.energy} energía${action.cost ? ` · $${action.cost} COP` : ''}`, holdDuration: effortHold(action.duration), energyCost: action.energy, animation: action.animation, mode: 'pests' };
    }
    return {
      actionText: `${plotState.fertilizerAdvice?.reason || 'Cultivo creciendo.'} Plaga ${plotState.pestPressure || 0}%.`,
      holdDuration: 0,
      energyCost: 0,
      mode: 'growing'
    };
  };

  const setupPlotInteractions = (state) => {
    plotsData.forEach(p => {
      const plotState = state.plots[p.id];
      const initialInfo = getPlotActionInfo(plotState, p.name);

      interactionSystem.register({
        id: `interact_${p.id}`,
        name: p.name,
        position: { x: p.x, y: 0.5, z: p.z },
        actionText: initialInfo.actionText,
        holdDuration: initialInfo.holdDuration,
        customDistance: sceneCoords.plotInteractDist,
        onHoldStart: async () => {
          const currentState = await farmAdapter.getState();
          if (!interactionSystem.isHolding || interactionSystem.holdingInteractable?.id !== `interact_${p.id}`) return;
          const curPlot = currentState.plots[p.id];
          const info = getPlotActionInfo(curPlot, p.name);
          player.faceWorkTarget(workTarget(p));

          if (info.mode === 'fertilize') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('Recupera energía antes de repartir el abono.', 'warning');
              interactionSystem.stopHold(true);
              return;
            }
            player.playActionAnimation('compost', info.holdDuration);
          }
          if (info.mode === 'pests') {
            const energy = info.energyCost;
            if (currentState.farmerEnergy < energy) {
              hud.showToast('Recupera fuerzas en la casa rural antes de retirar plagas.', 'warning');
              interactionSystem.stopHold(true);
              return;
            }
            player.playActionAnimation(info.animation, info.holdDuration);
          }
          if (info.mode === 'prepare') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Estás exhausto! El campesino no tiene fuerzas para labrar. Descansa en la Casa Rural con agua de panela.', 'warning', 4200);
              interactionSystem.stopHold(true);
              return;
            }
            player.playActionAnimation('hoe', info.holdDuration);
          } else if (info.mode === 'plant') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Demasiado cansado para sembrar! Descansa en la Casa Rural para recuperar energía.', 'warning', 4200);
              interactionSystem.stopHold(true);
              return;
            }
            // Verificar inventario de semillas antes de iniciar la animación
            const selSeed = currentState.selectedSeedId;
            const hasSeeds =
              (selSeed === 'native_community' && (currentState.nativeSeedInventory || 0) > 0) ||
              (selSeed === 'commercial_certified' && (currentState.commercialSeedInventory || 0) > 0) ||
              (selSeed === 'own_harvest' && (currentState.ownSeedInventory || 0) > 0);
            if (!hasSeeds) {
              hud.showToast('🌱 Sin semillas en inventario. Ve al Centro de Acopio y cómpralas primero.', 'warning', 4500);
              interactionSystem.stopHold(true);
              return;
            }
            player.playActionAnimation('plant', info.holdDuration);
          } else if (info.mode === 'harvest' || info.mode === 'clean') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Agotado para cosechar! Ve a descansar a la Casa Rural.', 'warning', 4200);
              interactionSystem.stopHold(true);
              return;
            }
            player.playActionAnimation('harvest', info.holdDuration);
          }
        },
        onHoldCancel: () => {
          player.cancelActionAnimation();
        },
        onInteract: async () => {
          audioSystem.playClick();
          const currentState = await farmAdapter.getState();
          const curPlot = currentState.plots[p.id];
          const info = getPlotActionInfo(curPlot, p.name);
          player.faceWorkTarget(workTarget(p));

          if (info.mode === 'prepare') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Estás exhausto! Descansa en la Casa Rural y tómate un agua de panela caliente.', 'warning', 4000);
              return;
            }
            // La animación e impactos ya ocurrieron durante la faena sostenida
            const res = await farmAdapter.prepareSoil(p.id);
            if (res.success) {
              hud.showToast('🌾 ' + res.message, 'success');
              audioSystem.playSuccess();
            } else {
              hud.showToast(res.message, 'warning');
            }
          } else if (info.mode === 'plant') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Estás sin energía para sembrar! Descansa en tu Casa Rural.', 'warning', 4000);
              return;
            }
            const res = await farmAdapter.plant(p.id);
            if (res.success) {
              hud.showToast('🌱 ' + res.message, 'success');
              audioSystem.playSuccess();
            } else {
              hud.showToast(res.message, 'warning');
            }
          } else if (info.mode === 'harvest' || info.mode === 'clean') {
            if (currentState.farmerEnergy < info.energyCost) {
              hud.showToast('⚠️ ¡Sin energía para cosechar! Descansa en tu Casa Rural.', 'warning', 4000);
              return;
            }
            const res = await farmAdapter.harvest(p.id);
            if (res.success) {
              guideChicken.celebrate();
              hud.showToast('🧺 ' + res.message, 'success');
              audioSystem.playSuccess();
            } else {
              hud.showToast(res.message, 'warning');
            }
          } else if (info.mode === 'fertilizerUnavailable') {
            hud.showToast(curPlot.fertilizerAdvice.reason, 'info');
          } else if (info.mode === 'fertilize') {
            const result = await farmAdapter.applyCompost(p.id);
            hud.showToast(result.message, result.success ? 'success' : 'warning', 5000);
            if (result.success) {
              particleSystem.emitSoilImpactParticles(player.getPosition(), player.getForwardVector?.());
              audioSystem.playSuccess();
            }
          } else if (info.mode === 'pests') {
            const result = await farmAdapter.controlPests(p.id);
            hud.showToast(result.message, result.success ? 'success' : 'warning', 5000);
            if (result.success) {
              pestVisuals.showTreatment(p.id);
              audioSystem.playSuccess();
            }
          } else {
            hud.showToast(`Cultivo en desarrollo. Plaga ${curPlot.pestPressure || 0}%. Revisa la humedad y vuelve mañana.`, 'info');
          }
        }
      });
    });
  };

  setupPlotInteractions(initialState);

  // C. Sensor IoT de Humedad
  interactionSystem.register({
    id: 'interact_sensor',
    name: 'Sensor IoT de Humedad de Suelo',
    position: { x: sceneCoords.sensor.x, y: 1.0, z: sceneCoords.sensor.z },
    actionText: 'Presiona E para consultar telemetría del sensor',
    onInteract: async () => {
      audioSystem.playClick();
      const state = await farmAdapter.getState();
      const p2 = state.plots.plot_2;
      modals.recordDecision(`Sensor IoT consultado (humedad ${p2.moisture}%)`);
      if (missionManager.handleEvent({ type: 'special', kind: 'sensor' })) {
        hud.renderMission(missionManager.getSnapshot());
      }
      hud.showToast(`📊 Telemetría Sensor: Humedad suelo = ${p2.moisture}% | Salud suelo = ${state.soilQuality}%`, 'info', 4500);
    }
  });

  // D. Compostera Orgánica
  interactionSystem.register({
    id: 'interact_compost',
    name: 'Compostera Orgánica',
    position: { x: sceneCoords.compost.x, y: 0.5, z: sceneCoords.compost.z },
    actionText: 'Mantén E: preparar o recoger compost (madura en 2 días)',
    holdDuration: 1.8,
    onHoldStart: () => {
      player.faceWorkTarget(sceneCoords.compost);
      player.playActionAnimation('compost');
    },
    onHoldCancel: () => player.cancelActionAnimation(),
    onInteract: async () => {
      audioSystem.playClick();
      const res = await farmAdapter.useComposter();
      if (res.success) {
        hud.showToast(res.message, 'success');
        audioSystem.playSuccess();
      } else {
        hud.showToast(res.message, 'warning');
      }
    }
  });

  // E. Almacén de Cosecha, Tienda y Centro de Acopio Comunitario
  interactionSystem.register({
    id: 'interact_warehouse',
    name: 'Almacén y Centro de Acopio Campesino',
    position: { x: sceneCoords.warehouse.x, y: 0.8, z: sceneCoords.warehouse.z },
    customDistance: isGlb ? 4.2 : null,
    actionText: 'Presiona E para abrir Tienda de Semillas y Centro de Acopio',
    onInteract: () => {
      audioSystem.playClick();
      modals.openWarehouseStore();
    }
  });

  // E2. Casa Rural (Casa café al final del camino este: descanso, estadísticas de cultivos y dormir)
  // Acceso exterior sobre el extremo del camino principal este-oeste, fuera de la colisión del edificio.
  let houseCoords = isGlb ? { x: 18.4, y: 0.8, z: -0.5 } : { x: -15.1, y: 0.8, z: -9.4 };
  if (isGlb && farmEnv?.glbRoot) {
    let brownHouseNode = null;
    farmEnv.glbRoot.traverse((node) => {
      const clean = (node.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!brownHouseNode && clean.startsWith('fabconvertedmodel')) {
        brownHouseNode = node;
      }
    });
    if (brownHouseNode) {
      const houseBox = new THREE.Box3().setFromObject(brownHouseNode);
      if (!houseBox.isEmpty()) {
        houseCoords = {
          x: Number((houseBox.min.x - 0.9).toFixed(2)),
          y: 0.8,
          z: Number((((houseBox.min.z + houseBox.max.z) * 0.5)).toFixed(2))
        };
      }
    }
  }
  interactionSystem.register({
    id: 'interact_house',
    name: 'Casa Rural (Hogar y Descanso)',
    position: { x: houseCoords.x, y: houseCoords.y, z: houseCoords.z },
    customDistance: isGlb ? 4.2 : 3.5,
    actionText: 'E · Casa Rural: descansar, revisar cultivos y cerrar los ojos',
    onInteract: () => {
      audioSystem.playClick();
      player.cancelActionAnimation();
      modals.openFarmerHouse();
    }
  });

  // F. Estación Multimedia (Semana 3) y Portal Neón (Semana 9) en área despejada del patio central
  const stationPos = new THREE.Vector3(-2.8, 0, -2.2);
  const multimediaStation = new MultimediaStation(scene, stationPos);
  player.addObstacle({ id: 'multimedia_station', type: 'circle', x: stationPos.x, z: stationPos.z, r: 0.65 });
  interactionSystem.register({
    id: 'interact_multimedia',
    name: 'Estación Multimedia de Telemetría',
    position: { x: stationPos.x, y: 1.5, z: stationPos.z },
    actionText: 'Presiona E para pausar/reanudar pantalla multimedia',
    onInteract: () => {
      audioSystem.playClick();
      const playing = multimediaStation.togglePlay();
      hud.showToast(playing ? '📺 Pantalla reanudada' : '⏸️ Pantalla pausada', 'info');
    }
  });

  // G. Rudy — Gallina Guía (Instrucciones de cómo jugar)

  hud.onChickenGuideStepChange = (step, index, total, voiceEnabled) => {
    guideChicken.setTalked(true);
    guideChicken.setTalking(true);
    audioSystem.playChickenCluck();
    if (voiceEnabled && step?.spokenText) {
      audioSystem.speakGuideText(step.spokenText);
    } else {
      audioSystem.stopGuideSpeech();
    }

  };

  let rudyTalkTimeout = null;
  let lastAutoRudyAt = -Infinity;
  let autoRudyAccumulator = 18; // dispara la primera viñeta pocos segundos después de iniciar

  const maybeTriggerAutoRudyBubble = ({ force = false, speak = true } = {}) => {
    if (!hud.autoRudyEnabled) return null;
    const inMenu = modals.startOverlay && !modals.startOverlay.classList.contains('hidden');
    if (inMenu || hud.isChickenGuideOpen() || interactionSystem.isHolding) return null;
    const now = performance.now();
    if (now - lastAutoRudyAt < (force ? 20000 : 45000)) return null;
    lastAutoRudyAt = now;
    autoRudyAccumulator = 0;
    const bubble = hud.triggerAutoRudyBubble({ force, speak });
    if (bubble) {
      guideChicken.setAlertState(bubble.urgency || 'normal');
    }
    return bubble;
  };

  hud.onRudySpeak = (spokenText) => {
    guideChicken.setTalked(true);
    guideChicken.setTalking(true);
    audioSystem.playChickenCluck();
    if (spokenText) {
      audioSystem.speakGuideText(spokenText);
    }
    if (rudyTalkTimeout) clearTimeout(rudyTalkTimeout);
    rudyTalkTimeout = setTimeout(() => {
      if (!hud.isChickenGuideOpen()) {
        guideChicken.setTalking(false);
      }
    }, 3600);
  };

  hud.onChickenVoiceToggle = (voiceEnabled, step) => {
    if (voiceEnabled && hud.isChickenGuideOpen()) {
      if (hud.chickenGuideTab === 'ai') {
        const analysis = hud.refreshRudyAI({ speak: false });
        if (analysis?.spokenText) audioSystem.speakGuideText(analysis.spokenText);
      } else if (step?.spokenText) {
        audioSystem.speakGuideText(step.spokenText);
      }
    } else {
      audioSystem.stopGuideSpeech();
    }
  };

  hud.onChickenGuideClose = (options = {}) => {
    guideChicken.setTalking(false);
    audioSystem.stopGuideSpeech();

    if (options.relock && !player.isLocked && hud.startOverlay?.classList.contains('hidden')) {
      player.requestLock();
    }
  };

  // Conectar cambio en el interactable con el prompt central del HUD y botón táctil móvil
  interactionSystem.onPromptChange = (item) => {
    hud.showInteractionPrompt(item);
    touchControls.setInteractable(item);
  };

  // Conectar barra/anillo de progreso de faena física continua con el HUD y efectos de impacto
  let hoeStrike1Triggered = false;
  let hoeStrike2Triggered = false;
  let laborFx1 = false;
  let laborFx2 = false;

  interactionSystem.onHoldProgress = (progress, item, isCancelled) => {
    hud.setHoldProgress(progress, item, isCancelled);

    if (isCancelled || progress <= 0.05 || progress >= 1.0) {
      hoeStrike1Triggered = false;
      hoeStrike2Triggered = false;
      laborFx1 = false;
      laborFx2 = false;
    }

    const text = item?.actionText?.toLowerCase() || '';
    if (!isCancelled && (text.includes('sembrar') || text.includes('trasplantar'))) {
      // Dos toques de la mano en la tierra: abrir el hueco y depositar la semilla
      const pos = player.getPosition();
      const fwd = { x: Math.sin(player.rotationY), z: Math.cos(player.rotationY) };
      const spot = { x: pos.x + fwd.x * 0.5, z: pos.z + fwd.z * 0.5 };
      if (!laborFx1 && progress >= 0.32) { laborFx1 = true; particleSystem.emitFootstepDust(spot); audioSystem.playFootstep(); }
      if (!laborFx2 && progress >= 0.57) { laborFx2 = true; particleSystem.emitFootstepDust(spot); }
    } else if (!isCancelled && (text.includes('cosechar') || text.includes('recolectar') || text.includes('desyerbar'))) {
      // La raíz se resiste y luego sale con tierra
      const pos = player.getPosition();
      const fwd = { x: Math.sin(player.rotationY), z: Math.cos(player.rotationY) };
      if (!laborFx1 && progress >= 0.30) { laborFx1 = true; player.applyCameraImpulse(0.02); }
      if (!laborFx2 && progress >= 0.56) {
        laborFx2 = true;
        particleSystem.emitSoilImpactParticles(pos, { x: fwd.x * 0.6, z: fwd.z * 0.6 });
        audioSystem.playFootstep();
        player.applyCameraImpulse(0.035);
      }
    }

    // Si está labrando con la azada, sincronizar los dos impactos rítmicos contra la tierra
    const isHoeing = text.includes('labrar') || text.includes('preparar') || text.includes('mullir');
    if (!isCancelled && isHoeing) {
      const pos = player.getPosition();
      const fwd = { x: Math.sin(player.rotationY), z: Math.cos(player.rotationY) };

      // Impacto 1: Golpe descendente inicial contra el terrón (~28% del progreso)
      if (!hoeStrike1Triggered && progress >= 0.28) {
        hoeStrike1Triggered = true;
        audioSystem.playHoeImpact();
        particleSystem.emitSoilImpactParticles(pos, fwd);
        player.applyCameraImpulse(0.045);
      }

      // Impacto 2: Segundo golpe potente encadenado (~74% del progreso)
      if (!hoeStrike2Triggered && progress >= 0.74) {
        hoeStrike2Triggered = true;
        audioSystem.playHoeImpact();
        particleSystem.emitSoilImpactParticles(pos, fwd);
        player.applyCameraImpulse(0.065);
      }
    }
  };

  // Escuchar cambios de estado del adaptador agrícola para refrescar el HUD y las opciones
  farmAdapter.on('stateChange', ({ state, action }) => {
    if (action === 'initialize') { victoryShown = false; document.getElementById('farm-victory')?.classList.add('hidden'); }
    if (state.goal?.complete && !victoryShown) {
      victoryShown = true;
      player.unlock();
      document.getElementById('farm-victory')?.classList.remove('hidden');
      audioSystem.playSuccess();
    }
    const goal = document.getElementById('farm-goal');
    if (goal && state.goal) goal.textContent = state.goal.complete ? '🏆 ¡Finca próspera! Meta cumplida. Puedes seguir cultivando o consultar Resultados.' : `Meta: $${Math.round(state.goal.current).toLocaleString('es-CO')} / $${state.goal.target.toLocaleString('es-CO')} COP`;
    const goalBar = document.getElementById('farm-goal-progress');
    if (goalBar && state.goal) goalBar.value = state.goal.progress;
    updateTrampleMarks(state);
    if (action === 'initialize' && state?.mode) {
      missionManager.reset(state.mode);
      hud.renderMission(missionManager.getSnapshot(), 'Estado cosecha: En desarrollo');
    }
    hud.updateFarmState(state);
    pestVisuals.sync(state);
    updatePestPanel(state);

    // Sincronizar la fatiga física del campesino (afecta animaciones, ritmo y velocidad)
    if (typeof state?.farmerEnergy === 'number') {
      player.setFatigueFromEnergy(state.farmerEnergy);
    }

    // Actualizar los textos de acción y tiempos de faena física de las parcelas
    plotsData.forEach(p => {
      const plotState = state.plots[p.id];
      if (plotState) {
        const info = getPlotActionInfo(plotState, p.name);
        interactionSystem.updateActionText(`interact_${p.id}`, info.actionText, info.holdDuration);
      }
    });
  });

  // Eventos de progreso de cultivo, misiones y animaciones
  farmAdapter.on('soilPrepared', ({ result }) => {
    if (result?.success) {
      // Los golpes de azada (partículas, sonido, cámara) ya se dieron durante la faena
      player.onLaborCompleted();
      modals.recordDecision(result.message);
      missionManager.handleEvent({ type: 'soilPrepared' });
      hud.renderMission(missionManager.getSnapshot());
    }
  });

  farmAdapter.on('cropPlanted', ({ result }) => {
    if (result?.success) {
      player.onLaborCompleted();
      modals.recordDecision(result.message);
      missionManager.handleEvent({ type: 'planted' });
      hud.renderMission(missionManager.getSnapshot());
      checkAndStartAutoIoT();
    }
  });

  farmAdapter.on('harvested', async ({ result }) => {
    if (result?.success) {
      player.onLaborCompleted();
      modals.recordDecision(result.message);
      const state = result.state || (await farmAdapter.getState());
      modals.recordHarvest(state, result.report);
      missionManager.handleEvent({ type: 'harvested', success: true, harvestKg: result.harvestKg });
      hud.renderMission(
        missionManager.getSnapshot(),
        result.harvestKg > 0
          ? 'Estado cosecha: Cosechada — Ve al almacén o abre Resultados'
          : 'Estado cosecha: Parcela limpiada'
      );
      audioSystem.playGameComplete();
    }
  });

  farmAdapter.on('compostApplied', ({ result }) => {
    if (result?.success) {
      player.playActionAnimation();
      const pos = player.getPosition();
      const fwd = { x: Math.sin(player.rotationY), z: Math.cos(player.rotationY) };
      particleSystem.emitSoilImpactParticles(pos, fwd);
      audioSystem.playHoeImpact();
      player.applyCameraImpulse(0.05);
      modals.recordDecision(result.message);
      missionManager.handleEvent({ type: 'special', kind: 'compost' });
      hud.renderMission(missionManager.getSnapshot());
    }
  });

  farmAdapter.on('thresholdChanged', ({ result }) => {
    if (result?.success) {
      modals.recordDecision(result.message);
      missionManager.handleEvent({ type: 'special', kind: 'threshold' });
      hud.renderMission(missionManager.getSnapshot());
      if (autoIoTActivePlotId) {
        autoIoTTargetMoisture = Math.min(85, result.threshold + 15);
      } else {
        checkAndStartAutoIoT();
      }
    }
  });

  farmAdapter.on('autoIrrigationChanged', ({ result }) => {
    if (result?.success) {
      if (!result.autoIrrigationEnabled && autoIoTActivePlotId) {
        stopAutoIoTIrrigation('Riego automático IoT desactivado', 'info');
      } else if (result.autoIrrigationEnabled) {
        checkAndStartAutoIoT();
      }
    }
  });

  // Activar partículas de riego y audio en las parcelas regadas desde el HUD o riego automático IoT
  farmAdapter.on('irrigated', ({ plotId, result }) => {
    if (result?.success) {
      player.playActionAnimation();
      modals.recordDecision(result.message);
      missionManager.handleEvent({ type: 'irrigated' });
      hud.renderMission(missionManager.getSnapshot());
    }
    if (result?.success && !isPumpSprayingManually) {
      const targetIds = result.irrigatedPlotIds || (plotId ? [plotId] : null);
      triggerIrrigationSprayBurst(3200, mapPlotIdsToEmitters(targetIds));
      audioSystem.playSuccess();
    }
  });

  farmAdapter.on('dayAdvanced', async ({ result }) => {
    if (result?.slept) skySystem.setTimeOfDay(WORK_START);
    if (['storm', 'flood', 'frost', 'heatwave'].includes(result?.state?.currentWeather?.id)) {
      const weather = result.state.currentWeather;
      hud.showToast(`${weather.icon} ${weather.name}: ${weather.description}`, 'warning', 8000);
    }
    if (result?.pestAlerts?.length) hud.showToast(result.pestAlerts.join(' '), 'warning', 7000);
    if (!naturalDayAdvanceInFlight && !result?.slept) {
      skySystem.triggerDayNightCycle();
    }
    const state = result?.state || (await farmAdapter.getState());
    if (state?.currentWeather?.id) {
      weatherSystem.setWeather(state.currentWeather.id);
    }
    const rudyAnalysis = analyzeFarmWithRudyAI(state, skySystem.getDayPhaseName?.() || 'Mañana');
    guideChicken.setAlertState(rudyAnalysis.urgency);
    if (hud.isChickenGuideOpen() && hud.chickenGuideTab === 'ai') {
      hud.refreshRudyAI({ speak: false });
    } else {
      maybeTriggerAutoRudyBubble({ force: rudyAnalysis.urgency === 'critical', speak: true });
    }
    missionManager.handleEvent({ type: 'dayAdvanced', state });
    const p = state?.plots?.[state.activePlotId];
    const ready = p && p.isPlanted && p.daysGrown >= p.daysToMature;
    hud.renderMission(
      missionManager.getSnapshot(),
      ready ? 'Estado cosecha: ¡Lista para cosechar!' : undefined
    );
    if (result?.autoTriggered && result.autoIrrigatedPlotIds?.length > 0 && !isPumpSprayingManually && !autoIoTActivePlotId) {
      triggerIrrigationSprayBurst(3200, mapPlotIdsToEmitters(result.autoIrrigatedPlotIds));
      audioSystem.playSuccess();
    }
    checkAndStartAutoIoT();
  });

  // 11. BINDINGS DE BOTONES DEL HUD
  const equipFertilizer = async () => {
    interactionSystem.stopHold(true);
    fertilizerEquipped = !fertilizerEquipped;
    const button = document.getElementById('btn-equip-fertilizer');
    if (button) { button.textContent = fertilizerEquipped ? '♻️ Guardar abono (B)' : '♻️ Equipar abono (B)'; button.setAttribute('aria-pressed', String(fertilizerEquipped)); }
    const state = await farmAdapter.getState();
    for (const plot of plotsData) {
      const info = getPlotActionInfo(state.plots[plot.id], plot.name);
      interactionSystem.updateActionText(`interact_${plot.id}`, info.actionText, info.holdDuration);
    }
    hud.showToast(fertilizerEquipped ? 'Abono equipado. Acércate al surco y mantén E para repartir una dosis.' : 'Abono guardado. Puedes continuar las labores.', 'info');
  };
  hud.onEquipFertilizer = equipFertilizer;
  document.getElementById('btn-equip-fertilizer')?.addEventListener('click', equipFertilizer);
  window.addEventListener('keydown', event => {
    if (event.code === 'KeyB' && !event.repeat && !player._isAnyModalOpen() && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)) equipFertilizer();
  });
  document.getElementById('btn-victory-continue')?.addEventListener('click', () => {
    document.getElementById('farm-victory').classList.add('hidden');
    player.requestLock();
  });
  // Selector de modo agrícola (resetea misiones al cambiar desde el HUD)
  if (hud.modeSelector) {
    hud.modeSelector.addEventListener('change', async (e) => {
      const mode = e.target.value;
      audioSystem.playClick();
      if (isPumpSprayingManually) {
        stopContinuousPump();
      }
      if (autoIoTActivePlotId) {
        await stopAutoIoTIrrigation();
      }
      await farmAdapter.initializeFarm(mode);
      missionManager.reset(mode);
      hud.renderMission(missionManager.getSnapshot(), 'Estado cosecha: En desarrollo');
      hud.showToast(`Modo cambiado a: ${mode.toUpperCase()}`, 'info');
      audioSystem.playSuccess();
      setTimeout(() => maybeTriggerAutoRudyBubble({ force: true, speak: true }), 900);
    });
  }

  // Modo Demostración Rápida (Sec. 33 — acelera el ciclo hasta maduración sin sustituir el flujo normal)
  if (hud.btnDemoFast) {
    hud.btnDemoFast.addEventListener('click', async () => {
      audioSystem.playClick();
      let st = await farmAdapter.getState();
      const pid = st.activePlotId;
      const p = st.plots[pid];
      if (!p.isPlanted && !p.isPrepared) await farmAdapter.prepareSoil(pid);
      if (!p.isPlanted) await farmAdapter.plant(pid);
      await farmAdapter.irrigate(pid);
      st = await farmAdapter.getState();
      const remaining = Math.max(1, st.plots[pid].daysToMature - st.plots[pid].daysGrown);
      for (let i = 0; i < remaining; i++) {
        await farmAdapter.advanceDay();
      }
      hud.showToast('⚡ Demo Ciclo: Cultivo maduro listo para cosechar', 'success', 3000);
    });
  }

  // Jornada campesina 07:00–18:00: casi cinco minutos reales de trabajo.
  let advanceDayPending = false;
  let naturalDayAdvanceInFlight = false;
  skySystem.setAutoCycle(true, {
    dayLengthSeconds: 480,
    startTimeOfDay: WORK_START,
    onDayComplete: async () => {
      const inMenu = modals.startOverlay && !modals.startOverlay.classList.contains('hidden');
      if (inMenu || player._isAnyModalOpen() || naturalDayAdvanceInFlight || advanceDayPending || modals.isPaused) return;
      naturalDayAdvanceInFlight = true;
      try {
        const currentDay = farmAdapter.simulation.day;
        await withRestTransition(async () => {
          const res = await farmAdapter.advanceDay();
          skySystem.setTimeOfDay(WORK_START);
          farmAdapter.simulation.timeOfDay = WORK_START;
          return { success: true, result: res, slept: true, previousDay: currentDay, newDay: farmAdapter.simulation.day };
        }, true, document, { currentDay });
        if (!player._isAnyModalOpen()) {
          hud.showToast(`🌅 Amanecer en la finca: Comenzó el Día ${farmAdapter.simulation.day}`, 'info', 3500);
        }
      } finally {
        naturalDayAdvanceInFlight = false;
      }
    }
  });

  // Botón del HUD para Avanzar Día (con transición y conteo visual del nuevo día)
  const triggerAdvanceDay = async () => {
    if (advanceDayPending || modals.isPaused || player._isAnyModalOpen()) return;
    advanceDayPending = true;
    try {
      audioSystem.playClick();
      const currentDay = farmAdapter.simulation.day;
      const res = await withRestTransition(async () => {
        const result = await farmAdapter.advanceDay();
        skySystem.setTimeOfDay(WORK_START);
        farmAdapter.simulation.timeOfDay = WORK_START;
        return { success: true, result, slept: true, previousDay: currentDay, newDay: farmAdapter.simulation.day };
      }, true, document, { currentDay });

      if (['storm', 'flood', 'frost', 'heatwave'].includes(res?.result?.state?.currentWeather?.id)) {
        multimediaStation.presentDailyNews(res.result.state.currentWeather, farmAdapter.simulation.day);
      }
      hud.showToast(`📅 Amanecer en la finca: Comenzó el Día ${farmAdapter.simulation.day}`, 'success');
      audioSystem.playSuccess();
    } catch (err) {
      console.warn('Error al avanzar día:', err);
      hud.showToast('No se pudo avanzar el día.', 'warning');
    } finally {
      advanceDayPending = false;
    }
  };

  if (hud.btnAdvanceDay) {
    hud.btnAdvanceDay.addEventListener('click', triggerAdvanceDay);
  }

  // Sincronizar ciclo día/tarde y descanso campesino
  modals.onRestCompleted = async (result) => {
    if (result?.success) {
      if (result.slept) {
        skySystem.setTimeOfDay(WORK_START);
        farmAdapter.simulation.timeOfDay = WORK_START;
      } else if (result.timeOfDay) {
        skySystem.setTimeOfDay(result.timeOfDay);
        farmAdapter.simulation.timeOfDay = result.timeOfDay;
      }
    }
  };

  farmAdapter.on('farmerRested', ({ result }) => {
    if (result?.success) {
      if (result.slept) {
        skySystem.setTimeOfDay(WORK_START);
        farmAdapter.simulation.timeOfDay = WORK_START;
      } else if (result.timeOfDay) {
        skySystem.setTimeOfDay(result.timeOfDay);
        farmAdapter.simulation.timeOfDay = result.timeOfDay;
      }
    }
  });

  // Botón Alternar Audio
  if (hud.btnToggleSound) {
    hud.btnToggleSound.addEventListener('click', () => {
      const active = audioSystem.toggleMute();
      if (hud.soundIcon) {
        hud.soundIcon.textContent = active ? '🔊' : '🔇';
      }
      hud.showToast(active ? 'Audio activado' : 'Audio silenciado', 'info', 1800);
    });
  }

  // Botón Alternar Lluvia
  if (hud.btnToggleRain) {
    hud.btnToggleRain.addEventListener('click', () => {
      const raining = particleSystem.toggleRain();
      audioSystem.playClick();
      hud.showToast(raining ? '🌧️ Lluvia ambiental activada' : '☀️ Clima despejado', 'info', 2000);
    });
  }

  // Cámara dual (tecla C también funciona dentro de PlayerController)
  if (hud.btnToggleCam) {
    hud.btnToggleCam.addEventListener('click', () => {
      const mode = player.toggleCameraMode();
      hud.showToast(mode === 'orbit' ? '🎥 Cámara orbital libre' : '🧑‍🌾 Cámara en tercera persona', 'info', 1800);
    });
  }

  // Panel lil-gui (Semanas 2 y 4) — oculto inicialmente en móvil para no tapar el HUD superior
  const debugGui = new DebugGUI({ scene, sunLight, ambientLight, hemiLight, player, farmAdapter, physicsWorld, particleSystem, audioSystem, farmLoader, multimediaStation, hud });
  if (typeof window !== 'undefined' && window.innerWidth <= 900) {
    debugGui.hide();
  }
  if (hud.btnToggleGui) {
    hud.btnToggleGui.addEventListener('click', () => debugGui.toggle && debugGui.toggle());
  }

  // Desbloquear audio y asegurar que suene /audio/bgm.mp3 tras cualquier interacción del jugador
  const ensureAudioOnGesture = () => {
    if (audioSystem.isMuted) return;
    if (!audioSystem.isAudioUnlocked || !audioSystem.isMusicPlaying()) {
      audioSystem.unlockAudio();
    }
  };
  window.addEventListener('pointerdown', ensureAudioOnGesture);
  window.addEventListener('keydown', ensureAudioOnGesture);

  const telemetryBtn = document.getElementById('btn-toggle-telemetry');
  const cropDashboard = document.getElementById('live-crop-dashboard');
  const toggleTelemetry = () => {
    if (!telemetryBtn || !cropDashboard) return;
    cropDashboard.classList.toggle('collapsed');
    const collapsed = cropDashboard.classList.contains('collapsed');
    telemetryBtn.setAttribute('aria-expanded', String(!collapsed));
    const arrow = telemetryBtn.querySelector('.telemetry-arrow');
    if (arrow) arrow.textContent = collapsed ? '▸' : '▾';
  };
  telemetryBtn?.addEventListener('click', toggleTelemetry);
  window.addEventListener('keydown', event => {
    if (event.code === 'KeyT' && !event.repeat && !['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target?.tagName)) {
      toggleTelemetry();
    }
  });

  modals.onRestStarted = async () => {
    interactionSystem.stopHold(true);
    player.cancelActionAnimation();
    if (isPumpSprayingManually) stopContinuousPump();
    if (autoIoTActivePlotId) await stopAutoIoTIrrigation();
  };
  modals.onSleepCompleted = async () => {
    const eyes = document.querySelector('.rest-eyes');
    eyes?.classList.add('dreaming');
    skySystem.triggerDayNightCycle();
    await new Promise(resolve => {
      let previous = performance.now();
      const step = now => {
        skySystem.update(Math.min(0.1, Math.max(0, (now - previous) / 1000)));
        previous = now;
        if (skySystem.isTransitioning) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    skySystem.setTimeOfDay(WORK_START);
    farmAdapter.simulation.timeOfDay = WORK_START;
    const homeOffset = new THREE.Vector3(houseCoords.x, 0, houseCoords.z).sub(player.position);
    camera.position.add(homeOffset);
    player.orbitControls?.target.add(homeOffset);
    player.setPosition(houseCoords.x, 0, houseCoords.z);
    player.setFatigueFromEnergy(100);
    const clock = skySystem.getClockInfo();
    hud.setDayPhase(skySystem.phaseName, clock.formatted, clock);
    eyes?.classList.remove('dreaming');
  };

  // 12. BUCLE PRINCIPAL DE JUEGO (ANIMATE TICK)
  let liveStatsElapsed = 0;
  let liveStatsPending = false;
  gameLoop.addUpdateCallback((delta, fps) => {
    const inMenu = modals.startOverlay && !modals.startOverlay.classList.contains('hidden');
    if (!inMenu && !modals.isPaused && !player._isAnyModalOpen() && isBedtime(skySystem.timeOfDay)) {
      skySystem.setTimeOfDay(WORK_END);
      farmAdapter.simulation.timeOfDay = WORK_END;
      void modals.restAtHouse({ sleep: true, automatic: true });
    }
    if (!inMenu && !modals.isPaused && !player._isAnyModalOpen()) {
      farmAdapter.simulation.recoverFarmerEnergy?.(delta);
    }
    farmAdapter.simulation.timeOfDay = skySystem.timeOfDay;
    liveStatsElapsed += delta;
    if (liveStatsElapsed >= 0.25 && !liveStatsPending) {
      liveStatsElapsed = 0;
      liveStatsPending = true;
      farmAdapter.getState().then(state => updatePestPanel(state)).catch(error => console.warn('No se pudo actualizar el tablero:', error)).finally(() => { liveStatsPending = false; });
    }
    if (!modals.isPaused) {
      // A. Actualizar jugador y cámara en tercera persona
      player.obstacles = player.obstacles.filter(obstacle => !obstacle.dynamicCrate);
      player.obstacles.push(...physicsWorld.getPlayerObstacles(player.position.y));
      player._resolvePenetration();
      const previousFootPosition = { x: player.position.x, z: player.position.z };
      player.update(delta);
      document.body.classList.toggle('near-crop', bedObstacles.some(bed => player.position.x > bed.minX - 1 && player.position.x < bed.maxX + 1 && player.position.z > bed.minZ - 1 && player.position.z < bed.maxZ + 1));
      if (!interactionSystem.isHolding) {
        for (const bed of bedObstacles) {
          if (player.position.x >= bed.minX && player.position.x <= bed.maxX && player.position.z >= bed.minZ && player.position.z <= bed.maxZ) {
            const plotId = bed.id.replace('bed_', '');
            const count = farmAdapter.simulation.plotRows[plotId].length;
            const visual = farmEnv.cropPlots[plotId];
            const row = Math.max(0, Math.min(count - 1, Math.round((player.position.z - visual.position.z + visual.depth / 2) / (visual.depth / (count + 1)) - 1)));
            if (farmAdapter.simulation.plots[plotId].rowIndex !== row) {
              farmAdapter.simulation.selectRow(plotId, row);
              const state = farmAdapter.simulation.getState();
              farmAdapter.syncVisuals(state);
              farmAdapter.emit('stateChange', { state, action: 'selectRow' });
            }
          }
        }
      }
      const contact = findTrampledPlant(cropFootprints, previousFootPosition, player.position);
      if (contact && performance.now() - contact.lastHit > 900 && !interactionSystem.isHolding) {
        contact.lastHit = performance.now();
        farmAdapter.trampleCrop(contact.plotId, contact.index, contact.rowIndex).then(result => {
          if (result.success && performance.now() - (player._lastTrampleNotice || 0) > 3500) {
            player._lastTrampleNotice = performance.now();
            hud.showToast(result.message, 'warning', 3200);
          }
        });
      }
      if (interactionSystem.isHolding && player._moveDirection.lengthSq() > 0.0001) {
        interactionSystem.stopHold(true);
      }
      const pPos = player.getPosition();
      physicsWorld.updatePlayerPosition(pPos);

      // B. Paso de física fija de Cannon-es (world.step(1/60, delta, 3)) y sincronización de matrices
      physicsWorld.step(delta);

      // C. Actualizar atmósfera (nubes + ciclo continuo Mañana/Mediodía/Tarde/Noche + clima dinámico), fauna, molino, gallina guía y partículas
      const isInMenu = modals.startOverlay && !modals.startOverlay.classList.contains('hidden');
      skySystem.autoCycleEnabled = !isInMenu;
      if (!player._isAnyModalOpen()) skySystem.update(delta);
      const clockInfo = skySystem.getClockInfo();
      hud.setDayPhase(skySystem.phaseName, clockInfo.formatted, clockInfo);
      weatherSystem.update(delta, {
        preserveDayCycle: skySystem.autoCycleEnabled && !skySystem.isTransitioning,
        skySystem
      });
      const isNight = skySystem.phaseName === 'Noche';
      wildlifeSystem.update(delta, isNight);
      if (farmEnv && farmEnv.environment && typeof farmEnv.environment.update === 'function') {
        farmEnv.environment.update(delta);
      }
      guideChicken.update(delta, pPos, { enabled: !isInMenu && !hud.isChickenGuideOpen(), obstacles: player.obstacles, bounds: player.bounds });
      const rudyObstacle = player.obstacles.find(obstacle => obstacle.id === 'guide_chicken');
      if (rudyObstacle) { rudyObstacle.x = guideChicken.position.x; rudyObstacle.z = guideChicken.position.z; }
      autoRudyAccumulator += delta;
      if (autoRudyAccumulator >= 22) {
        maybeTriggerAutoRudyBubble({ force: false, speak: true });
      }
      particleSystem.update(delta);
      pestVisuals.update(delta);
      if (isPumpSprayingManually && !pumpStepPending) {
        pumpTickAcc += delta;
        if (pumpTickAcc >= PUMP_TICK_SECONDS) {
          const stepSeconds = Math.min(2.0, pumpTickAcc);
          pumpTickAcc = 0;
          pumpStepPending = true;
          farmAdapter
            .irrigateContinuousStep(stepSeconds)
            .then((stepRes) => {
              if (!isPumpSprayingManually || !stepRes) return;
              if (stepRes.applied) {
                pumpSessionMoistureGain += stepRes.moistureGain || 0;
                pumpSessionWaterUsedL += stepRes.waterUsedL || 0;
                if (!pumpSessionMissionCounted) {
                  pumpSessionMissionCounted = true;
                  missionManager.handleEvent({ type: 'irrigated' });
                  hud.renderMission(missionManager.getSnapshot());
                }
              }
              if (stepRes.stoppedReason === 'insufficient_budget') {
                stopContinuousPump('Riego detenido: presupuesto insuficiente.', 'warning');
              } else if (stepRes.stoppedReason === 'empty_tank') {
                stopContinuousPump('¡Tanque sin agua! Riego detenido automáticamente', 'warning');
              } else if (stepRes.stoppedReason === 'all_full') {
                stopContinuousPump('💧 Parcelas al 100% de humedad — Riego detenido', 'success');
              }
            })
            .finally(() => {
              pumpStepPending = false;
            });
        }
      } else if (!isPumpSprayingManually && autoIoTActivePlotId && !autoIoTStepPending) {
        autoIoTTickAcc += delta;
        if (autoIoTTickAcc >= PUMP_TICK_SECONDS) {
          const stepSeconds = Math.min(2.0, autoIoTTickAcc);
          autoIoTTickAcc = 0;
          autoIoTStepPending = true;
          farmAdapter
            .irrigateContinuousStep(stepSeconds, autoIoTActivePlotId, 5, autoIoTTargetMoisture)
            .then((stepRes) => {
              if (!autoIoTActivePlotId || !stepRes) return;
              if (stepRes.applied) {
                autoIoTMoistureGain += stepRes.moistureGain || 0;
                autoIoTWaterUsedL += stepRes.waterUsedL || 0;
              }
              if (stepRes.stoppedReason === 'insufficient_budget') {
                stopAutoIoTIrrigation('Sensor IoT: riego detenido por falta de presupuesto.', 'warning');
              } else if (stepRes.stoppedReason === 'empty_tank') {
                stopAutoIoTIrrigation('⚠️ Alerta IoT: tanque sin agua, riego automático detenido', 'warning');
              } else if (stepRes.stoppedReason === 'target_reached' || stepRes.stoppedReason === 'all_full') {
                stopAutoIoTIrrigation('📡 Sensor IoT: humedad óptima restablecida automáticamente', 'success');
                autoIoTCheckAcc = PUMP_TICK_SECONDS;
              }
            })
            .finally(() => {
              autoIoTStepPending = false;
            });
        }
      } else if (!isPumpSprayingManually && !autoIoTActivePlotId && !autoIoTStepPending) {
        autoIoTCheckAcc += delta;
        if (autoIoTCheckAcc >= 1.0) {
          autoIoTCheckAcc = 0;
          checkAndStartAutoIoT();
        }
      }
      multimediaStation.update(delta);
      if (multimediaStation.checkTeleport(pPos)) {
        audioSystem.playSuccess();
        hud.showToast('🌀 Portal activado: regresando al patio central', 'success', 3000);
        player.setPosition(0, 0, -2);
      }

      // D. Detección de proximidad para interacción [E] y progreso de faena física campesina
      interactionSystem.update(pPos, delta);

      // E. Detección de zonas espaciales por triggers (Radial y AABB)
      triggerSystem.update(pPos);

      // F. Actualizar datos en el HUD
      hud.updateCoordinates(pPos.x, pPos.y, pPos.z);
    }
    hud.updateFps(fps);

    // G. Renderizar escena
    renderer.render(scene, camera);
  });

  // Esperar modelo del granjero y gallina guía antes de revelar la escena
  hud.updateLoadingProgress(95, 'Cargando personaje granjero y gallina guía...');
  await Promise.all([player.ready, guideChicken.ready]);

  // Finalizar carga y arrancar el bucle
  hud.updateLoadingProgress(100, '¡Finca lista!');
  setTimeout(() => {
    hud.hideLoadingScreen();
    gameLoop.start();
    console.log('✅ AgroRescate 3D inicializado y ejecutándose a 60 FPS.');
  }, 400);
}

// Iniciar aplicación al cargar el DOM
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
