import {
  startServer,
  PlayerEntity,
  Entity,
  BlockTextureRegistry,
  Quaternion,
  RigidBodyType,
  ColliderShape,
  CollisionGroup,
  BlockType,
  World,
  SceneUI,
  Audio,
  Collider,
  PlayerEvent,
  EntityModelAnimationLoopMode,
} from 'hytopia';

// Some hosts mount /app as read-only, so atlas generation must stay disabled.
BlockTextureRegistry.instance.generate = false;

import MyEntityController from './MyEntityController';

import worldMap from './assets/map.json' with { type: 'json' };

// Game state
interface GameState {
  redScore: number;
  blueScore: number;
  isRoundActive: boolean;
  timeRemaining: number;
}

const gameData: GameState = {
  redScore: 0,
  blueScore: 0,
  isRoundActive: false,
  timeRemaining: 300,
};

// Constants
const LOBBY_COUNTDOWN = 60;
const ROUND_DURATION = 300;
const RESPAWN_DELAY = 10000;
const SCORE_ZONES = {
  red: 4,
  blue: -2
};
const MAP_CENTER_X = 0;
const SCORE_CHECK_INTERVAL = 100;

const BACKGROUND_MUSIC = new Audio({
  uri: 'audio/age-of-sword-5.mp3',
  loop: true,
  volume: 0.3,
});

let scoreCheckInterval: ReturnType<typeof setInterval> | undefined;
let scoreAnnounceInterval: ReturnType<typeof setInterval> | undefined;
let countdownInterval: ReturnType<typeof setInterval> | undefined;

// Team tracking
const RED_TEAM_PLAYERS = new Set<PlayerEntity>();
const BLUE_TEAM_PLAYERS = new Set<PlayerEntity>();

// Lobby state
let lobbyState: 'awaitingPlayers' | 'starting' | 'inProgress' = 'awaitingPlayers';
let gameCountdownStartTime: number | null = null;
let gameStartTime: number | null = null;

// NPC references for despawning during rounds
let redNpcEntity: Entity | undefined;
let blueNpcEntity: Entity | undefined;
let redTeamSceneUi: SceneUI | undefined;
let blueTeamSceneUi: SceneUI | undefined;

// Sword spawn positions
const SWORD_SPAWNS = {
  red: { x: 45, y: 7, z: -3 },
  blue: { x: -43, y: 7, z: 7 },
};

// Team selection positions
const TEAM_SELECTION_POSITIONS = {
  red: { x: 45, y: 7, z: -4 },
  blue: { x: -44, y: 7, z: 8 },
};

interface PlayerState {
  isTagged: boolean;
  respawnTimer?: ReturnType<typeof setTimeout>;
  lastTagTime?: number;
}

const PLAYER_STATES = new Map<PlayerEntity, PlayerState>();

const RANDOM_NAMES = [
  'SwordMaster', 'BladeDancer', 'KnightRider', 'DuelMaster', 'ShadowBlade',
  'StormBringer', 'DragonSlayer', 'PhantomKnight', 'SteelHeart', 'BattleMage',
  'DuskRaider', 'FrostBlade', 'ThunderKnight', 'MysticWarrior', 'BladeRunner',
  'StarChaser', 'DawnBreaker', 'NightStalker', 'LightBringer', 'SkyRider',
  'MoonHunter', 'SunWarrior', 'WindWalker', 'FireDancer', 'IceRunner'
];

const usedNames = new Set<string>();

function getRandomPlayerName(): string {
  const availableNames = RANDOM_NAMES.filter(name => !usedNames.has(name));
  if (availableNames.length === 0) {
    const baseName = RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)];
    let number = 1;
    while (usedNames.has(`${baseName}${number}`)) {
      number++;
    }
    const newName = `${baseName}${number}`;
    usedNames.add(newName);
    return newName;
  }

  const randomName = availableNames[Math.floor(Math.random() * availableNames.length)];
  usedNames.add(randomName);
  return randomName;
}

function createTeamSword(world: World, team: 'red' | 'blue', spawnPosition: { x: number, y: number, z: number }) {
  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === `${team}_sword` || entity.name === `${team}_sword_child`) {
      entity.despawn();
    }
  });

  const sword = new Entity({
    name: `${team}_sword`,
    modelUri: 'models/sword.gltf',
    rigidBodyOptions: {
      type: RigidBodyType.DYNAMIC,
    },
  });

  sword.spawn(world, spawnPosition);

  sword.createAndAddChildCollider({
    shape: ColliderShape.CYLINDER,
    radius: 1,
    halfHeight: 0.5,
    collisionGroups: {
      belongsTo: [CollisionGroup.ENTITY_SENSOR],
      collidesWith: [CollisionGroup.ENTITY],
    },
    isSensor: true,
    onCollision: (other: BlockType | Entity, started: boolean) => {
      if (started && other instanceof PlayerEntity) {
        const controller = other.controller as MyEntityController;
        if (!controller || controller.sword) return;

        const playerState = PLAYER_STATES.get(other) || { isTagged: false };
        if (playerState.isTagged) {
          world.chatManager.sendBroadcastMessage("Cannot pick up sword while tagged!", 'FF0000');
          return;
        }

        if ((team === 'red' && controller.team === 'blue') ||
            (team === 'blue' && controller.team === 'red')) {
          const swordChildEntity = new Entity({
            name: `${team}_sword_child`,
            modelUri: 'models/sword.gltf',
            parent: other,
            parentNodeName: 'hand_right_anchor',
          });

          swordChildEntity.spawn(
            world,
            { x: 0, y: 0.3, z: 0.5 },
            Quaternion.fromEuler(-90, 0, 90),
          );

          controller.sword = swordChildEntity;
          sword.despawn();

          world.chatManager.sendBroadcastMessage(
            `${other.player.username} picked up the ${team} team's sword!`,
            team === 'red' ? 'FF0000' : '0000FF'
          );
        } else {
          world.chatManager.sendBroadcastMessage("You can only pick up the enemy team's sword!", 'FF0000');
        }
      }
    },
  });

  return sword;
}

function spawnTeamSelectionNPCs(world: World) {
  redNpcEntity = new Entity({
    name: 'Red Team Captain',
    modelUri: 'models/npcs/enemies/mindflayer.gltf',
    modelAnimations: [{ name: 'idle', loopMode: EntityModelAnimationLoopMode.LOOP, play: true }],
    modelScale: 0.4,
    rigidBodyOptions: {
      type: RigidBodyType.KINEMATIC_POSITION,
      rotation: { x: 0, y: 1, z: 0, w: 0 },
      colliders: [
        Collider.optionsFromModelUri('models/npcs/enemies/mindflayer.gltf', 0.4),
        {
          shape: ColliderShape.CYLINDER,
          radius: 2,
          halfHeight: 2,
          isSensor: true,
          onCollision: (other: BlockType | Entity, started: boolean) => {
            if (other instanceof PlayerEntity && started) {
              addPlayerToTeam(world, other, 'red');
            }
          }
        }
      ],
    },
  });

  redNpcEntity.spawn(world, TEAM_SELECTION_POSITIONS.red);

  redTeamSceneUi = new SceneUI({
    templateId: 'team-selection-ui',
    attachedToEntity: redNpcEntity,
    offset: { x: 0, y: 2.5, z: 0 },
  });

  redTeamSceneUi.load(world);

  blueNpcEntity = new Entity({
    name: 'Blue Team Captain',
    modelUri: 'models/npcs/enemies/mindflayer.gltf',
    modelAnimations: [{ name: 'idle', loopMode: EntityModelAnimationLoopMode.LOOP, play: true }],
    modelScale: 0.4,
    rigidBodyOptions: {
      type: RigidBodyType.KINEMATIC_POSITION,
      rotation: { x: 0, y: -1, z: 0, w: 0 },
      colliders: [
        Collider.optionsFromModelUri('models/npcs/enemies/mindflayer.gltf', 0.4),
        {
          shape: ColliderShape.CYLINDER,
          radius: 2,
          halfHeight: 2,
          isSensor: true,
          onCollision: (other: BlockType | Entity, started: boolean) => {
            if (other instanceof PlayerEntity && started) {
              addPlayerToTeam(world, other, 'blue');
            }
          }
        }
      ],
    },
  });

  blueNpcEntity.spawn(world, TEAM_SELECTION_POSITIONS.blue);

  blueTeamSceneUi = new SceneUI({
    templateId: 'team-selection-ui',
    attachedToEntity: blueNpcEntity,
    offset: { x: 0, y: 2.5, z: 0 },
  });

  blueTeamSceneUi.load(world);
}

function despawnTeamSelectionNPCs() {
  if (redNpcEntity?.isSpawned) redNpcEntity.despawn();
  if (blueNpcEntity?.isSpawned) blueNpcEntity.despawn();
  if (redTeamSceneUi) redTeamSceneUi.unload();
  if (blueTeamSceneUi) blueTeamSceneUi.unload();
  redNpcEntity = undefined;
  blueNpcEntity = undefined;
  redTeamSceneUi = undefined;
  blueTeamSceneUi = undefined;
}

const MAX_TEAM_SIZE = 5;
const SPECTATOR_POSITION = { x: 2, y: 28, z: 1 };

function registerPlayerCollisionHandlers(world: World, playerEntity: PlayerEntity) {
  playerEntity.createAndAddChildCollider({
    shape: ColliderShape.CYLINDER,
    radius: 0.8,
    halfHeight: 0.75,
    collisionGroups: {
      belongsTo: [CollisionGroup.ENTITY_SENSOR],
      collidesWith: [CollisionGroup.ENTITY, CollisionGroup.ENTITY_SENSOR],
    },
    isSensor: true,
    tag: 'tagSensor',
    onCollision: (other: BlockType | Entity, started: boolean) => {
      if (!started || !gameData.isRoundActive) return;
      if (!(other instanceof PlayerEntity)) return;

      const controller = playerEntity.controller as MyEntityController;
      const otherController = other.controller as MyEntityController;

      if (!controller?.team || !otherController?.team || controller.team === otherController.team) return;

      if (controller.divineShield || controller.hasShieldImmunity) {
        handlePlayerTag(world, playerEntity, other);
        return;
      }
      if (otherController.divineShield || otherController.hasShieldImmunity) {
        handlePlayerTag(world, other, playerEntity);
        return;
      }

      if (controller.sword || otherController.sword) {
        world.chatManager.sendBroadcastMessage('Player collision! Resetting positions...', 'FFFF00');
        resetAfterScore(world);
        return;
      }

      const entityX = playerEntity.position.x;
      const otherEntityX = other.position.x;

      const entityInRedTerritory = entityX > 1;
      const entityInBlueTerritory = entityX < 1;
      const otherInRedTerritory = otherEntityX > 1;
      const otherInBlueTerritory = otherEntityX < 1;

      const entityCanTag = (controller.team === 'red' && entityInRedTerritory) ||
                          (controller.team === 'blue' && entityInBlueTerritory);
      const otherCanTag = (otherController.team === 'red' && otherInRedTerritory) ||
                          (otherController.team === 'blue' && otherInBlueTerritory);

      if (entityCanTag && !otherCanTag) {
        handlePlayerTag(world, other, playerEntity);
        world.chatManager.sendBroadcastMessage(
          `${playerEntity.name} defended their territory!`,
          controller.team === 'red' ? 'FF0000' : '0000FF'
        );
      } else if (otherCanTag && !entityCanTag) {
        handlePlayerTag(world, playerEntity, other);
        world.chatManager.sendBroadcastMessage(
          `${other.name} defended their territory!`,
          otherController.team === 'red' ? 'FF0000' : '0000FF'
        );
      }
    },
  });
}

function addPlayerToTeam(world: World, playerEntity: PlayerEntity, team: 'red' | 'blue') {
  const currentController = playerEntity.controller as MyEntityController;

  if (currentController?.team === team) {
    return;
  }

  if (gameData.isRoundActive) {
    world.chatManager.sendBroadcastMessage("Cannot change teams during an active round!", 'FF0000');
    return;
  }

  const targetTeam = team === 'red' ? RED_TEAM_PLAYERS : BLUE_TEAM_PLAYERS;
  if (targetTeam.size >= MAX_TEAM_SIZE) {
    if (RED_TEAM_PLAYERS.size >= 1 && BLUE_TEAM_PLAYERS.size >= 1) {
      world.chatManager.sendBroadcastMessage(`${team} team is full! Maximum ${MAX_TEAM_SIZE} players per team.`, 'FF0000');
      playerEntity.setPosition(SPECTATOR_POSITION);
    } else {
      const otherTeam = team === 'red' ? 'blue' : 'red';
      world.chatManager.sendBroadcastMessage(`${team} team is full! Please join the ${otherTeam} team.`, 'FF0000');
    }
    return;
  }

  RED_TEAM_PLAYERS.delete(playerEntity);
  BLUE_TEAM_PLAYERS.delete(playerEntity);

  const playerCamera = playerEntity.player.camera;
  const oldPlayerState = PLAYER_STATES.get(playerEntity);

  const modelUri = team === 'red' ? 'models/red-player.gltf' : 'models/blue-player.gltf';

  const newPlayerEntity = new PlayerEntity({
    player: playerEntity.player,
    name: playerEntity.name,
    modelUri: modelUri,
    modelScale: 0.5,
    controller: new MyEntityController({
      team: team
    }),
  });

  const oldPosition = playerEntity.position;
  const oldRotation = playerEntity.rotation;
  const oldVelocity = playerEntity.linearVelocity;

  newPlayerEntity.spawn(world, oldPosition, oldRotation);
  newPlayerEntity.setLinearVelocity(oldVelocity);

  // Register collision handlers on the new entity
  registerPlayerCollisionHandlers(world, newPlayerEntity);

  const newController = newPlayerEntity.controller as MyEntityController;

  if (oldPlayerState) {
    PLAYER_STATES.set(newPlayerEntity, oldPlayerState);
    PLAYER_STATES.delete(playerEntity);
  }

  const oldController = playerEntity.controller as MyEntityController;
  if (oldController?.divineShield) {
    const newShield = new Entity({
      name: 'divine_shield_child',
      modelUri: 'models/items/golden-apple.gltf',
      modelScale: 0.8,
      parent: newPlayerEntity,
      parentNodeName: 'head'
    });

    newShield.spawn(world, { x: 0, y: 0.5, z: 0 });

    newController.divineShield = newShield;
    oldController.divineShield.despawn();
    oldController.divineShield = undefined;
  }

  playerCamera.setAttachedToEntity(newPlayerEntity);
  playerEntity.despawn();

  if (team === 'red') {
    RED_TEAM_PLAYERS.add(newPlayerEntity);
  } else {
    BLUE_TEAM_PLAYERS.add(newPlayerEntity);
  }

  world.chatManager.sendBroadcastMessage(
    `${newPlayerEntity.name} (${newPlayerEntity.player.username}) joined ${team} team!`,
    team === 'red' ? 'FF0000' : '0000FF'
  );

  updateUiState(world);

  if (RED_TEAM_PLAYERS.size >= 1 && BLUE_TEAM_PLAYERS.size >= 1 && lobbyState === 'awaitingPlayers') {
    startGame(world);
    world.chatManager.sendBroadcastMessage('Teams are ready! Game will start in 1 minute!', '00FF00');
    world.chatManager.sendBroadcastMessage('More players can still join during the countdown!', '00FF00');
  }
}

function updateUiState(world: World) {
  const uiState = {
    redTeamCount: RED_TEAM_PLAYERS.size,
    blueTeamCount: BLUE_TEAM_PLAYERS.size,
    gameState: lobbyState,
    scores: {
      red: gameData.redScore,
      blue: gameData.blueScore,
    },
    timeRemaining: gameData.timeRemaining,
    teams: {
      red: Array.from(RED_TEAM_PLAYERS).map(p => {
        const controller = p.controller as MyEntityController;
        return `${p.name}|${p.player.username}|${!!controller?.sword}`;
      }),
      blue: Array.from(BLUE_TEAM_PLAYERS).map(p => {
        const controller = p.controller as MyEntityController;
        return `${p.name}|${p.player.username}|${!!controller?.sword}`;
      }),
    },
  };

  const players = Array.from(RED_TEAM_PLAYERS).concat(Array.from(BLUE_TEAM_PLAYERS));
  players.forEach(entity => {
    const controller = entity.controller as MyEntityController;
    const playerUiState = {
      ...uiState,
      stamina: {
        current: controller.currentStamina,
        max: controller.maxStamina
      }
    };
    entity.player.ui.sendData(playerUiState);
  });
}

const MAX_TEAM_DIFFERENCE = 1;

function balanceTeams(world: World) {
  const redSize = RED_TEAM_PLAYERS.size;
  const blueSize = BLUE_TEAM_PLAYERS.size;
  const difference = Math.abs(redSize - blueSize);

  if (difference <= MAX_TEAM_DIFFERENCE) {
    return;
  }

  const sourceTeam = redSize > blueSize ? RED_TEAM_PLAYERS : BLUE_TEAM_PLAYERS;
  const targetTeamColor = redSize > blueSize ? 'blue' : 'red';

  const playersToMove = Math.floor(difference / 2);
  const players = Array.from(sourceTeam);
  const selectedPlayers = new Set<PlayerEntity>();

  while (selectedPlayers.size < playersToMove && players.length > 0) {
    const randomIndex = Math.floor(Math.random() * players.length);
    const player = players[randomIndex];
    selectedPlayers.add(player);
    players.splice(randomIndex, 1);
  }

  selectedPlayers.forEach(player => {
    addPlayerToTeam(world, player, targetTeamColor as 'red' | 'blue');
    world.chatManager.sendBroadcastMessage(
      `${player.name} was moved to ${targetTeamColor} team for balance!`,
      targetTeamColor === 'red' ? 'FF0000' : '0000FF'
    );
  });

  updateUiState(world);
}

function allPlayersHaveTeams(world: World): boolean {
  const allPlayers = world.entityManager.getAllEntities()
    .filter(e => e instanceof PlayerEntity) as PlayerEntity[];

  return allPlayers.every(player => {
    const controller = player.controller as MyEntityController;
    return controller?.team === 'red' || controller?.team === 'blue';
  });
}

function assignRemainingPlayers(world: World) {
  const unassignedPlayers = world.entityManager.getAllEntities()
    .filter(e => e instanceof PlayerEntity)
    .filter(e => {
      const controller = (e as PlayerEntity).controller as MyEntityController;
      return !controller?.team;
    }) as PlayerEntity[];

  if (unassignedPlayers.length === 0) return;

  unassignedPlayers.forEach(player => {
    if (RED_TEAM_PLAYERS.size >= MAX_TEAM_SIZE && BLUE_TEAM_PLAYERS.size >= MAX_TEAM_SIZE) {
      if (RED_TEAM_PLAYERS.size >= 1 && BLUE_TEAM_PLAYERS.size >= 1) {
        world.chatManager.sendBroadcastMessage(
          `${player.name} moved to spectator (teams full)`,
          'FFFF00'
        );
        player.setPosition(SPECTATOR_POSITION);
      } else {
        if (RED_TEAM_PLAYERS.size === 0) {
          addPlayerToTeam(world, player, 'red');
        } else if (BLUE_TEAM_PLAYERS.size === 0) {
          addPlayerToTeam(world, player, 'blue');
        }
      }
      return;
    }

    const redSize = RED_TEAM_PLAYERS.size;
    const blueSize = BLUE_TEAM_PLAYERS.size;

    let assignedTeam: 'red' | 'blue';
    if (redSize >= MAX_TEAM_SIZE) {
      assignedTeam = 'blue';
    } else if (blueSize >= MAX_TEAM_SIZE) {
      assignedTeam = 'red';
    } else if (redSize < blueSize) {
      assignedTeam = 'red';
    } else if (blueSize < redSize) {
      assignedTeam = 'blue';
    } else {
      assignedTeam = Math.random() < 0.5 ? 'red' : 'blue';
    }

    addPlayerToTeam(world, player, assignedTeam);
  });

  updateUiState(world);
}

function startGame(world: World) {
  lobbyState = 'starting';
  gameStartTime = Date.now();

  balanceTeams(world);

  gameData.timeRemaining = LOBBY_COUNTDOWN;

  countdownInterval = setInterval(() => {
    gameData.timeRemaining--;

    if (gameData.timeRemaining > 10 && allPlayersHaveTeams(world)) {
      world.chatManager.sendBroadcastMessage('All players ready! Starting soon...', '00FF00');
      gameData.timeRemaining = 10;
      balanceTeams(world);
    }

    updateUiState(world);

    if (gameData.timeRemaining <= 10 ||
        gameData.timeRemaining === 30 ||
        gameData.timeRemaining === 60) {
      world.chatManager.sendBroadcastMessage(`Game starting in ${gameData.timeRemaining} seconds!`, '00FF00');

      if (gameData.timeRemaining === 10) {
        balanceTeams(world);
      }
    }

    if (gameData.timeRemaining <= 0) {
      clearInterval(countdownInterval);
      assignRemainingPlayers(world);
      balanceTeams(world);
      startRound(world);
    }
  }, 1000);

  updateUiState(world);
}

// Potion spawn positions
const POTION_SPAWN_POSITIONS = [
  { x: 31, y: 4, z: -21 },
  { x: 35, y: 4, z: 18 },
  { x: -33, y: 4, z: -16 },
  { x: -28, y: 4, z: 23 },
];

function createWaterPotion(world: World, position: { x: number, y: number, z: number }) {
  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'water_potion' &&
        entity.position.x === position.x &&
        entity.position.z === position.z) {
      entity.despawn();
    }
  });

  const potion = new Entity({
    name: 'water_potion',
    modelUri: 'models/items/potion-water.gltf',
    modelScale: 1.2,
    rigidBodyOptions: {
      type: RigidBodyType.KINEMATIC_POSITION,
      colliders: [
        {
          shape: ColliderShape.CAPSULE,
          radius: 0.2,
          halfHeight: 0.3,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY],
            collidesWith: [CollisionGroup.BLOCK],
          },
        },
        {
          shape: ColliderShape.CYLINDER,
          radius: 1,
          halfHeight: 0.5,
          isSensor: true,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY_SENSOR],
            collidesWith: [CollisionGroup.ENTITY],
          },
          onCollision: (other: BlockType | Entity, started: boolean) => {
            if (started && other instanceof PlayerEntity) {
              const controller = other.controller as MyEntityController;
              if (!controller) return;

              if (controller.potion) {
                world.chatManager.sendBroadcastMessage(
                  `${other.name} already has a potion!`,
                  'FF0000'
                );
                return;
              }

              const potionChild = new Entity({
                name: 'water_potion_child',
                modelUri: 'models/items/potion-water.gltf',
                modelScale: 0.8,
                parent: other,
                parentNodeName: 'hand_left_anchor',
              });

              potionChild.spawn(
                world,
                { x: 0.3, y: 0.1, z: 0.2 },
                Quaternion.fromEuler(-90, 0, 0),
              );

              controller.potion = potionChild;
              potion.despawn();

              world.chatManager.sendBroadcastMessage(
                `${other.name} picked up a water potion! Press E to use it.`,
                '00FFFF'
              );
            }
          }
        }
      ]
    }
  });

  potion.spawn(world, position);
  potion.setRotation(Quaternion.fromEuler(0, 0, 0));

  const floatInterval = setInterval(() => {
    if (!potion.isSpawned) {
      clearInterval(floatInterval);
      return;
    }
    const newRotation = Quaternion.fromEuler(0, (Date.now() / 1000) * 50 % 360, 0);
    potion.setRotation(newRotation);
  }, 16);
}

// Divine shield (golden apple) spawn positions
const APPLE_SPAWN_POSITIONS = [
  { x: -7, y: 3, z: -11 },
  { x: 9, y: 3, z: 15 },
];
const APPLE_SPAWN_INTERVAL = 60000;

function createDivineShield(world: World, position: { x: number, y: number, z: number }) {
  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'divine_shield' &&
        Math.abs(entity.position.x - position.x) < 0.1 &&
        Math.abs(entity.position.z - position.z) < 0.1) {
      entity.despawn();
    }
  });

  const apple = new Entity({
    name: 'divine_shield',
    modelUri: 'models/items/golden-apple.gltf',
    modelScale: 1.2,
    rigidBodyOptions: {
      type: RigidBodyType.KINEMATIC_POSITION,
      colliders: [
        {
          shape: ColliderShape.CAPSULE,
          radius: 0.2,
          halfHeight: 0.3,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY],
            collidesWith: [CollisionGroup.BLOCK],
          },
        },
        {
          shape: ColliderShape.CYLINDER,
          radius: 1,
          halfHeight: 0.5,
          isSensor: true,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY_SENSOR],
            collidesWith: [CollisionGroup.ENTITY],
          },
          onCollision: (other: BlockType | Entity, started: boolean) => {
            if (started && other instanceof PlayerEntity) {
              const controller = other.controller as MyEntityController;
              if (!controller) return;

              if (controller.divineShield) {
                return;
              }

              const appleChild = new Entity({
                name: 'divine_shield_child',
                modelUri: 'models/items/golden-apple.gltf',
                modelScale: 0.8,
                parent: other,
                parentNodeName: 'head',
              });

              appleChild.spawn(
                world,
                { x: 0, y: 0.5, z: 0 },
                Quaternion.fromEuler(0, 0, 0),
              );

              controller.divineShield = appleChild;
              apple.despawn();

              world.chatManager.sendBroadcastMessage(
                `${other.name} is protected by a divine shield!`,
                'FFD700'
              );
            }
          }
        }
      ]
    }
  });

  apple.spawn(world, position);

  const floatInterval = setInterval(() => {
    if (!apple.isSpawned) {
      clearInterval(floatInterval);
      return;
    }
    const newRotation = Quaternion.fromEuler(0, (Date.now() / 1000) * 50 % 360, 0);
    apple.setRotation(newRotation);
  }, 16);
}

const MINIMAP_UPDATE_INTERVAL = 100;

function getMinimapData(world: World) {
  const players = [...RED_TEAM_PLAYERS, ...BLUE_TEAM_PLAYERS].map(player => {
    const controller = player.controller as MyEntityController;
    return {
      x: player.position.x,
      z: player.position.z,
      team: controller.team,
      hasSword: !!controller.sword
    };
  });

  const powerups = world.entityManager.getAllEntities()
    .filter(entity => ['golden_sword_powerup', 'water_potion', 'divine_shield', 'red_sword', 'blue_sword']
      .includes(entity.name || ''))
    .map(entity => ({
      x: entity.position.x,
      z: entity.position.z,
      type: entity.name === 'golden_sword_powerup' ? 'powerup' :
            entity.name === 'water_potion' ? 'potion' :
            entity.name === 'divine_shield' ? 'shield' :
            entity.name || 'powerup'
    }));

  return {
    players,
    powerups
  };
}

function startRound(world: World) {
  lobbyState = 'inProgress';
  gameData.isRoundActive = true;

  despawnTeamSelectionNPCs();
  gameData.timeRemaining = ROUND_DURATION;
  gameData.redScore = 0;
  gameData.blueScore = 0;

  BACKGROUND_MUSIC.play(world);

  resetAfterScore(world);

  world.chatManager.sendBroadcastMessage('Round started! You have 5 minutes!', '00FF00');

  scoreCheckInterval = setInterval(() => {
    checkForScoring(world);
    updateRoundTimer(world);
  }, SCORE_CHECK_INTERVAL);

  scoreAnnounceInterval = setInterval(() => {
    if (!gameData.isRoundActive) {
      clearInterval(scoreAnnounceInterval);
      return;
    }
    world.chatManager.sendBroadcastMessage(`Current Score - Red: ${gameData.redScore}, Blue: ${gameData.blueScore}`, 'FFFF00');
  }, 60000);

  createGoldenSwordPowerup(world);
  const powerupInterval = setInterval(() => {
    if (!gameData.isRoundActive) {
      clearInterval(powerupInterval);
      return;
    }
    createGoldenSwordPowerup(world);
  }, GOLDEN_SWORD_SPAWN_INTERVAL);

  POTION_SPAWN_POSITIONS.forEach(position => createWaterPotion(world, position));
  const potionInterval = setInterval(() => {
    if (!gameData.isRoundActive) {
      clearInterval(potionInterval);
      return;
    }
    POTION_SPAWN_POSITIONS.forEach(position => createWaterPotion(world, position));
  }, POTION_SPAWN_INTERVAL);

  APPLE_SPAWN_POSITIONS.forEach(position => createDivineShield(world, position));
  const shieldInterval = setInterval(() => {
    if (!gameData.isRoundActive) {
      clearInterval(shieldInterval);
      return;
    }
    APPLE_SPAWN_POSITIONS.forEach(position => createDivineShield(world, position));
  }, APPLE_SPAWN_INTERVAL);

  const minimapInterval = setInterval(() => {
    if (!gameData.isRoundActive) {
      clearInterval(minimapInterval);
      return;
    }

    const minimapData = getMinimapData(world);
    const players = [...RED_TEAM_PLAYERS, ...BLUE_TEAM_PLAYERS];
    players.forEach(player => {
      player.player.ui.sendData({
        minimap: minimapData
      });
    });
  }, MINIMAP_UPDATE_INTERVAL);

  updateUiState(world);
}

function updateRoundTimer(world: World) {
  if (!gameData.isRoundActive) return;

  gameData.timeRemaining = Math.max(0, gameData.timeRemaining - (SCORE_CHECK_INTERVAL / 1000));
  updateUiState(world);

  if (gameData.timeRemaining <= 0) {
    endGame(world);
  }
}

function checkForScoring(world: World) {
  if (!gameData.isRoundActive) return;

  const allPlayers = [...RED_TEAM_PLAYERS, ...BLUE_TEAM_PLAYERS];

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (!controller?.sword) return;

    const playerX = playerEntity.position.x;
    const team = controller.team;

    if (team === 'red' && controller.sword.name === 'blue_sword_child') {
      if (playerX > SCORE_ZONES.red) {
        addScore(world, 'red');
        resetAfterScore(world);
      }
    } else if (team === 'blue' && controller.sword.name === 'red_sword_child') {
      if (playerX < SCORE_ZONES.blue) {
        addScore(world, 'blue');
        resetAfterScore(world);
      }
    }
  });
}

function addScore(world: World, team: 'red' | 'blue') {
  if (team === 'red') {
    gameData.redScore++;
  } else {
    gameData.blueScore++;
  }

  const explodeSound = new Audio({
    uri: 'audio/explode.mp3',
    volume: 0.8,
    position: { x: MAP_CENTER_X, y: 7, z: 0 },
    referenceDistance: 50,
  });
  explodeSound.play(world);

  world.chatManager.sendBroadcastMessage(`${team.toUpperCase()} team scored! Red: ${gameData.redScore}, Blue: ${gameData.blueScore}`, 'FFFF00');
  updateUiState(world);
}

function resetAfterScore(world: World) {
  const allPlayers = [...RED_TEAM_PLAYERS, ...BLUE_TEAM_PLAYERS];

  const explodeSound = new Audio({
    uri: 'audio/explode.mp3',
    volume: 0.6,
    position: { x: MAP_CENTER_X, y: 7, z: 0 },
    referenceDistance: 50,
  });
  explodeSound.play(world);

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller?.sword) {
      controller.sword.despawn();
      controller.sword = undefined;
    }
  });

  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'red_sword' || entity.name === 'blue_sword') {
      entity.despawn();
    }
  });

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller?.team === 'red') {
      playerEntity.setPosition({ x: 47, y: 7, z: -1 });
    } else if (controller?.team === 'blue') {
      playerEntity.setPosition({ x: -45, y: 7, z: 5 });
    }
  });

  setTimeout(() => {
    createTeamSword(world, 'red', SWORD_SPAWNS.red);
    createTeamSword(world, 'blue', SWORD_SPAWNS.blue);
    world.chatManager.sendBroadcastMessage('New swords have spawned!', '00FF00');
  }, 500);
}

function cleanupGameState(world: World) {
  BACKGROUND_MUSIC.pause();

  [scoreCheckInterval, scoreAnnounceInterval, countdownInterval].forEach(interval => {
    if (interval) clearInterval(interval);
  });
  scoreCheckInterval = undefined;
  scoreAnnounceInterval = undefined;
  countdownInterval = undefined;

  PLAYER_STATES.forEach((state) => {
    if (state.respawnTimer) clearTimeout(state.respawnTimer);
  });
  PLAYER_STATES.clear();

  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name?.includes('sword')) {
      entity.despawn();
    }
  });

  const allPlayers = world.entityManager.getAllEntities()
    .filter(e => e instanceof PlayerEntity) as PlayerEntity[];

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller) {
      if (controller.sword) {
        controller.sword.despawn();
        controller.sword = undefined;
      }
      controller.canWalk = () => true;
      controller.canJump = () => true;
      controller.canRun = () => true;
      controller.team = undefined;
    }
    playerEntity.setPosition({ x: 0, y: 10, z: 0 });
  });

  RED_TEAM_PLAYERS.clear();
  BLUE_TEAM_PLAYERS.clear();

  gameData.redScore = 0;
  gameData.blueScore = 0;
  gameData.isRoundActive = false;
  gameData.timeRemaining = ROUND_DURATION;

  lobbyState = 'awaitingPlayers';
  gameStartTime = null;
  gameCountdownStartTime = null;

  const currentPlayers = world.entityManager.getAllEntities()
    .filter(e => e instanceof PlayerEntity)
    .map(e => e.name);

  usedNames.forEach(name => {
    if (!currentPlayers.includes(name)) {
      usedNames.delete(name);
    }
  });

  updateUiState(world);

  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'golden_sword_powerup') {
      entity.despawn();
    }
  });

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller) {
      controller.runVelocity = 8;
      controller.walkVelocity = 4;
      playerEntity.stopModelAnimations(['speed_boost_effect']);
    }
  });

  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'water_potion' || entity.name === 'water_potion_child') {
      entity.despawn();
    }
  });

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller?.potion) {
      controller.potion.despawn();
      controller.potion = undefined;
    }
  });

  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'divine_shield' || entity.name === 'divine_shield_child') {
      entity.despawn();
    }
  });

  allPlayers.forEach(playerEntity => {
    const controller = playerEntity.controller as MyEntityController;
    if (controller) {
      if (controller.divineShield) {
        controller.divineShield.despawn();
        controller.divineShield = undefined;
      }
      controller._shieldImmunityEndTime = undefined;
    }
  });

  world.entityManager.getAllEntities()
    .filter(e => e instanceof PlayerEntity)
    .forEach(player => {
      (player as PlayerEntity).player.ui.sendData({
        minimap: { players: [], powerups: [] }
      });
    });

  spawnTeamSelectionNPCs(world);
}

function endGame(world: World) {
  gameData.isRoundActive = false;

  BACKGROUND_MUSIC.pause();

  const winner = gameData.redScore > gameData.blueScore ? 'red' :
                gameData.blueScore > gameData.redScore ? 'blue' : 'tie';

  const fanfare = new Audio({
    uri: 'audio/trumpet.mp3',
    volume: 0.7,
    position: { x: 0, y: 10, z: 0 },
    referenceDistance: 100,
  });
  fanfare.play(world);

  if (winner === 'tie') {
    world.chatManager.sendBroadcastMessage('Game Over - It\'s a tie!', 'FFFF00');
  } else {
    world.chatManager.sendBroadcastMessage(`Game Over - ${winner.toUpperCase()} team wins!`, 'FFFF00');
  }
  world.chatManager.sendBroadcastMessage(`Final Scores - Red: ${gameData.redScore}, Blue: ${gameData.blueScore}`, 'FFFF00');

  setTimeout(() => {
    cleanupGameState(world);
    world.chatManager.sendBroadcastMessage('Game reset! Join a team to start a new game!', '00FF00');
  }, 10000);
}

function handlePlayerTag(world: World, taggedPlayer: PlayerEntity, tagger: PlayerEntity) {
  const controller = taggedPlayer.controller as MyEntityController;
  const taggedState = PLAYER_STATES.get(taggedPlayer) || { isTagged: false };

  if (controller.divineShield || controller.hasShieldImmunity) {
    if (controller.divineShield) {
      controller.divineShield.despawn();
      controller.divineShield = undefined;
      controller.setShieldImmunity();

      const shieldBreakSound = new Audio({
        uri: 'audio/glass-break-1.mp3',
        volume: 0.7,
        position: taggedPlayer.position,
      });
      shieldBreakSound.play(world);

      world.chatManager.sendBroadcastMessage(
        `${taggedPlayer.name}'s divine shield protected them from being tagged!`,
        'FFD700'
      );
    }
    return;
  }

  const now = Date.now();
  if (taggedState.isTagged ||
      (taggedState.lastTagTime && now - taggedState.lastTagTime < 1000)) {
    return;
  }

  const hitSound = new Audio({
    uri: 'audio/hit-metal-hard-anvil.mp3',
    volume: 1.0,
    position: taggedPlayer.position,
    referenceDistance: 10,
  });
  hitSound.play(world);

  taggedState.isTagged = true;
  taggedState.lastTagTime = now;
  PLAYER_STATES.set(taggedPlayer, taggedState);

  controller.canWalk = () => !taggedState.isTagged;
  controller.canJump = () => !taggedState.isTagged;
  controller.canRun = () => !taggedState.isTagged;

  if (controller.sword) {
    controller.sword.despawn();
    controller.sword = undefined;
    world.chatManager.sendBroadcastMessage(`${taggedPlayer.name} dropped their sword!`, 'FFFF00');
  }

  world.chatManager.sendBroadcastMessage(
    `${taggedPlayer.name} (${taggedPlayer.player.username}) was tagged by ${tagger.name} (${tagger.player.username})! Respawning in ${RESPAWN_DELAY/1000} seconds...`,
    'FFFF00'
  );

  taggedState.respawnTimer = setTimeout(() => {
    taggedState.isTagged = false;
    controller.canWalk = () => true;
    controller.canJump = () => true;
    controller.canRun = () => true;

    const spawnPos = controller.team === 'red'
      ? { x: 46, y: 7, z: 8 }
      : { x: -44, y: 7, z: -4 };
    taggedPlayer.setPosition(spawnPos);

    world.chatManager.sendBroadcastMessage(`${taggedPlayer.name} has respawned!`, '00FF00');
  }, RESPAWN_DELAY);
}

// Golden sword powerup constants
const GOLDEN_SWORD_SPAWN_INTERVAL = 60000;
const SPEED_BOOST_DURATION = 10000;
const SPEED_BOOST_MULTIPLIER = 1.33;
const GOLDEN_SWORD_SPAWN_POSITION = { x: 1, y: 6, z: 0 };
const POTION_SPAWN_INTERVAL = 60000;

function createGoldenSwordPowerup(world: World) {
  world.entityManager.getAllEntities().forEach(entity => {
    if (entity.name === 'golden_sword_powerup') {
      entity.despawn();
    }
  });

  const goldenSword = new Entity({
    name: 'golden_sword_powerup',
    modelUri: 'models/sword-golden.gltf',
    modelScale: 0.8,
    rigidBodyOptions: {
      type: RigidBodyType.KINEMATIC_POSITION,
      colliders: [
        {
          shape: ColliderShape.CAPSULE,
          radius: 0.2,
          halfHeight: 0.5,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY],
            collidesWith: [CollisionGroup.BLOCK],
          },
        },
        {
          shape: ColliderShape.CYLINDER,
          radius: 1,
          halfHeight: 0.5,
          isSensor: true,
          collisionGroups: {
            belongsTo: [CollisionGroup.ENTITY_SENSOR],
            collidesWith: [CollisionGroup.ENTITY],
          },
          onCollision: (other: BlockType | Entity, started: boolean) => {
            if (started && other instanceof PlayerEntity) {
              const controller = other.controller as MyEntityController;
              if (!controller) return;

              const originalRunVelocity = controller.runVelocity;
              const originalWalkVelocity = controller.walkVelocity;

              controller.runVelocity *= SPEED_BOOST_MULTIPLIER;
              controller.walkVelocity *= SPEED_BOOST_MULTIPLIER;

              if (controller.potion && controller.divineShield) {
                const juggernautSound = new Audio({
                  uri: 'audio/thunder-strike-1.mp3',
                  volume: 0.8,
                  referenceDistance: 50,
                  position: other.position,
                });
                juggernautSound.play(world);

                world.chatManager.sendBroadcastMessage(
                  `${other.name} HAS BECOME THE JUGGERNAUT!`,
                  'FF00FF'
                );
              }

              world.chatManager.sendBroadcastMessage(
                `${other.name} got a speed boost power-up!`,
                'FFD700'
              );

              goldenSword.despawn();

              setTimeout(() => {
                controller.runVelocity = originalRunVelocity;
                controller.walkVelocity = originalWalkVelocity;
                other.stopModelAnimations(['speed_boost_effect']);

                world.chatManager.sendBroadcastMessage(
                  `${other.name}'s speed boost has worn off!`,
                  'FFD700'
                );
              }, SPEED_BOOST_DURATION);
            }
          }
        }
      ]
    }
  });

  goldenSword.spawn(world, GOLDEN_SWORD_SPAWN_POSITION);
  goldenSword.setRotation(Quaternion.fromEuler(-90, 0, 0));

  const floatInterval = setInterval(() => {
    if (!goldenSword.isSpawned) {
      clearInterval(floatInterval);
      return;
    }
    const newRotation = Quaternion.fromEuler(-90, (Date.now() / 1000) * 50 % 360, 0);
    goldenSword.setRotation(newRotation);
  }, 16);
}

startServer(world => {
  world.loadMap(worldMap as any);

  spawnTeamSelectionNPCs(world);

  world.on(PlayerEvent.JOINED_WORLD, ({ player }) => {
    player.ui.load('ui/index.html');

    const randomName = getRandomPlayerName();
    const playerEntity = new PlayerEntity({
      player,
      name: randomName,
      modelUri: 'models/white-player.gltf',
      modelScale: 0.5,
      controller: new MyEntityController(),
    });

    if (gameData.isRoundActive) {
      playerEntity.spawn(world, SPECTATOR_POSITION);
      world.chatManager.sendBroadcastMessage(
        `${randomName} joined as spectator (round in progress)`,
        'FFFF00'
      );
    } else {
      playerEntity.spawn(world, { x: 0, y: 10, z: 0 });
    }

    registerPlayerCollisionHandlers(world, playerEntity);

    updateUiState(world);

    world.chatManager.sendBroadcastMessage('=== Welcome to Capture the Sword! ===', '00FF00');
    world.chatManager.sendBroadcastMessage('Game Rules:', '00FF00');
    world.chatManager.sendBroadcastMessage('1. Join a team by approaching the team captains', '00FF00');
    world.chatManager.sendBroadcastMessage('2. Steal the enemy team\'s sword and bring it to your side', '00FF00');
    world.chatManager.sendBroadcastMessage('3. Tag enemy players to freeze them for 10 seconds', '00FF00');
    world.chatManager.sendBroadcastMessage('4. If you\'re carrying a sword and get tagged, the sword resets', '00FF00');
    world.chatManager.sendBroadcastMessage('5. Team with most points after 5 minutes wins!', '00FF00');
  });

  world.on(PlayerEvent.LEFT_WORLD, ({ player }) => {
    const entities = world.entityManager.getPlayerEntitiesByPlayer(player);
    entities.forEach(entity => {
      usedNames.delete(entity.name);

      RED_TEAM_PLAYERS.delete(entity);
      BLUE_TEAM_PLAYERS.delete(entity);

      const playerState = PLAYER_STATES.get(entity);
      if (playerState?.respawnTimer) {
        clearTimeout(playerState.respawnTimer);
      }
      PLAYER_STATES.delete(entity);

      const controller = entity.controller as MyEntityController;
      if (controller?.sword) {
        controller.sword.despawn();
        controller.sword = undefined;
      }

      entity.despawn();
    });

    const remainingPlayers = world.entityManager.getAllEntities()
      .filter(e => e instanceof PlayerEntity);
    if (remainingPlayers.length === 0) {
      cleanupGameState(world);
    } else {
      updateUiState(world);
    }
  });
});
