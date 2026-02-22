import {
  Audio,
  BaseEntityController,
  ColliderShape,
  CoefficientCombineRule,
  CollisionGroup,
  Entity,
  EntityEvent,
  EntityModelAnimationLoopMode,
  PlayerEntity,
  BlockType,
} from 'hytopia';

import type {
  PlayerInput,
  PlayerCameraOrientation,
  Vector3Like,
} from 'hytopia';

const STAMINA_RESTORE_AMOUNT = 200;
const SHIELD_IMMUNITY_DURATION = 500;

export interface MyEntityControllerOptions {
  jumpVelocity?: number;
  runVelocity?: number;
  walkVelocity?: number;
  canJump?: () => boolean;
  canWalk?: () => boolean;
  canRun?: () => boolean;
  maxStamina?: number;
  staminaRegenRate?: number;
  staminaDrainRate?: number;
  team?: 'red' | 'blue';
}

export default class MyEntityController extends BaseEntityController {
  private static readonly BASE_ENTITY_HEIGHT = 1.5;
  private static readonly GROUND_SENSOR_HEIGHT_SCALE = 0.125;
  private static readonly GROUND_SENSOR_RADIUS_SCALE = 0.23;
  private static readonly WALL_COLLIDER_HEIGHT_SCALE = 0.33;
  private static readonly WALL_COLLIDER_RADIUS_SCALE = 0.40;

  public jumpVelocity: number = 10;
  public runVelocity: number = 8;
  public walkVelocity: number = 4;

  public maxStamina: number = 250;
  public currentStamina: number;
  public staminaRegenRate: number = 20;
  public staminaDrainRate: number = 30;

  public get canSprint(): boolean {
    return this.currentStamina > 0;
  }

  public canWalk: (controller: MyEntityController) => boolean = () => true;
  public canRun: (controller: MyEntityController) => boolean = () => true;
  public canJump: (controller: MyEntityController) => boolean = () => true;

  private _stepAudio: Audio | undefined;
  private _groundContactCount: number = 0;
  private _platform: Entity | undefined;
  private _sword?: Entity;
  public _shieldImmunityEndTime?: number;
  private _team?: 'red' | 'blue';
  private _potion?: Entity;
  private _divineShield?: Entity;

  public get team(): 'red' | 'blue' | undefined { return this._team; }
  public set team(value: 'red' | 'blue' | undefined) { this._team = value; }

  public get potion(): Entity | undefined { return this._potion; }
  public set potion(value: Entity | undefined) {
    if (value && this._potion) return;
    this._potion = value;
  }

  public get divineShield(): Entity | undefined { return this._divineShield; }
  public set divineShield(value: Entity | undefined) { this._divineShield = value; }

  public get hasShieldImmunity(): boolean {
    return this._shieldImmunityEndTime !== undefined &&
           Date.now() < this._shieldImmunityEndTime;
  }

  public setShieldImmunity() {
    this._shieldImmunityEndTime = Date.now() + SHIELD_IMMUNITY_DURATION;
  }

  public constructor(options: MyEntityControllerOptions = {}) {
    super();

    this.jumpVelocity = options.jumpVelocity ?? this.jumpVelocity;
    this.runVelocity = options.runVelocity ?? this.runVelocity;
    this.walkVelocity = options.walkVelocity ?? this.walkVelocity;
    this.canWalk = options.canWalk ?? this.canWalk;
    this.canRun = options.canRun ?? this.canRun;
    this.canJump = options.canJump ?? this.canJump;
    this.maxStamina = options.maxStamina ?? this.maxStamina;
    this.staminaRegenRate = options.staminaRegenRate ?? this.staminaRegenRate;
    this.staminaDrainRate = options.staminaDrainRate ?? this.staminaDrainRate;
    this.currentStamina = this.maxStamina;
    this._team = options.team;
  }

  public get isGrounded(): boolean { return this._groundContactCount > 0; }
  public get isOnPlatform(): boolean { return !!this._platform; }
  public get platform(): Entity | undefined { return this._platform; }

  public get sword(): Entity | undefined { return this._sword; }
  public set sword(value: Entity | undefined) { this._sword = value; }

  public override attach(entity: Entity) {
    super.attach(entity);

    this._stepAudio = new Audio({
      uri: 'audio/sfx/step/stone/stone-step-04.mp3',
      loop: true,
      volume: 0.1,
      referenceDistance: 2,
      cutoffDistance: 15,
      attachedToEntity: entity,
    });

    entity.setCcdEnabled(true);
    entity.lockAllRotations();
  }

  public spawn(entity: Entity) {
    if (!entity.isSpawned) {
      console.error('MyEntityController.spawn(): Entity is not spawned!');
      return;
    }

    // Ground sensor
    entity.createAndAddChildCollider({
      shape: ColliderShape.CYLINDER,
      radius: MyEntityController.GROUND_SENSOR_RADIUS_SCALE * (entity.height / MyEntityController.BASE_ENTITY_HEIGHT),
      halfHeight: MyEntityController.GROUND_SENSOR_HEIGHT_SCALE * (entity.height / MyEntityController.BASE_ENTITY_HEIGHT),
      collisionGroups: {
        belongsTo: [CollisionGroup.ENTITY_SENSOR],
        collidesWith: [CollisionGroup.BLOCK, CollisionGroup.ENTITY, CollisionGroup.ENVIRONMENT_ENTITY],
      },
      isSensor: true,
      relativePosition: { x: 0, y: -entity.height / 2, z: 0 },
      tag: 'groundSensor',
      onCollision: (_other: BlockType | Entity, started: boolean) => {
        if (!entity.isSpawned) return;

        if (!(_other instanceof BlockType) || !_other.isLiquid) {
          this._groundContactCount += started ? 1 : -1;
        }

        if (!this._groundContactCount) {
          const jumpAnim = entity.getModelAnimation('jump_loop') || entity.getModelAnimation('jump-loop');
          jumpAnim?.restart();
        } else {
          entity.stopModelAnimations(['jump_loop', 'jump-loop']);
        }

        if (!(_other instanceof Entity)) return;

        if (started) {
          this._platform = _other;
        } else if (_other === this._platform && !started) {
          this._platform = undefined;
        }
      },
    });

    // Wall collider
    entity.createAndAddChildCollider({
      shape: ColliderShape.CAPSULE,
      halfHeight: MyEntityController.WALL_COLLIDER_HEIGHT_SCALE * (entity.height / MyEntityController.BASE_ENTITY_HEIGHT),
      radius: MyEntityController.WALL_COLLIDER_RADIUS_SCALE * (entity.height / MyEntityController.BASE_ENTITY_HEIGHT),
      collisionGroups: {
        belongsTo: [CollisionGroup.ENTITY_SENSOR],
        collidesWith: [CollisionGroup.BLOCK, CollisionGroup.ENTITY, CollisionGroup.ENVIRONMENT_ENTITY],
      },
      friction: 0,
      frictionCombineRule: CoefficientCombineRule.Min,
      tag: 'wallCollider',
    });
  }

  public tickWithPlayerInput(entity: PlayerEntity, input: PlayerInput, cameraOrientation: PlayerCameraOrientation, deltaTimeMs: number) {
    if (!entity.isSpawned || !entity.world) return;

    super.tickWithPlayerInput(entity, input, cameraOrientation, deltaTimeMs);

    const { w, a, s, d, sp, sh, e } = input;
    const { yaw } = cameraOrientation;
    const currentVelocity = entity.linearVelocity;
    const targetVelocities = { x: 0, y: 0, z: 0 };

    // Handle potion use with E key
    if (e && this._potion && this._potion.isSpawned) {
      this.currentStamina = Math.min(this.maxStamina, this.currentStamina + STAMINA_RESTORE_AMOUNT);

      const drinkSound = new Audio({
        uri: 'audio/glass-break-1.mp3',
        volume: 0.5,
        position: entity.position,
      });
      drinkSound.play(entity.world);

      this._potion.despawn();
      this._potion = undefined;

      entity.world.chatManager.sendBroadcastMessage(
        `${entity.name} used a water potion!`,
        '00FFFF'
      );
    }

    // Stamina system
    const deltaTimeSeconds = deltaTimeMs / 1000;
    const isMoving = w || a || s || d;
    const wantsToSprint = sh && isMoving;

    if (wantsToSprint && this.canSprint) {
      this.currentStamina = Math.max(0, this.currentStamina - this.staminaDrainRate * deltaTimeSeconds);
    } else if (!wantsToSprint) {
      this.currentStamina = Math.min(this.maxStamina, this.currentStamina + this.staminaRegenRate * deltaTimeSeconds);
    }

    if (this.currentStamina < 0) {
      this.currentStamina = 0;
    }

    const isRunning = sh && this.canSprint;

    // Animations — try underscore names (custom models) then hyphen names (default model)
    const getAnim = (name: string) =>
      entity.getModelAnimation(name) || entity.getModelAnimation(name.replace(/_/g, '-'));

    if (this.isGrounded && (w || a || s || d)) {
      if (isRunning) {
        const runAnimations = ['run_upper', 'run_lower'];
        entity.stopAllModelAnimations(anim =>
          runAnimations.includes(anim.name) || runAnimations.map(n => n.replace(/_/g, '-')).includes(anim.name));
        for (const n of runAnimations) {
          const anim = getAnim(n);
          if (anim) { anim.setLoopMode(EntityModelAnimationLoopMode.LOOP); anim.play(); }
        }
        this._stepAudio?.setPlaybackRate(0.81);
      } else {
        const walkAnimations = ['walk_upper', 'walk_lower'];
        entity.stopAllModelAnimations(anim =>
          walkAnimations.includes(anim.name) || walkAnimations.map(n => n.replace(/_/g, '-')).includes(anim.name));
        for (const n of walkAnimations) {
          const anim = getAnim(n);
          if (anim) { anim.setLoopMode(EntityModelAnimationLoopMode.LOOP); anim.play(); }
        }
        this._stepAudio?.setPlaybackRate(0.55);
      }

      this._stepAudio?.play(entity.world, !this._stepAudio?.isPlaying);
    } else {
      this._stepAudio?.pause();
      const idleAnimations = ['idle_upper', 'idle_lower'];
      entity.stopAllModelAnimations(anim =>
        idleAnimations.includes(anim.name) || idleAnimations.map(n => n.replace(/_/g, '-')).includes(anim.name));
      for (const n of idleAnimations) {
        const anim = getAnim(n);
        if (anim) { anim.setLoopMode(EntityModelAnimationLoopMode.LOOP); anim.play(); }
      }
    }

    // Calculate movement velocities
    if ((isRunning && this.canRun(this)) || (!isRunning && this.canWalk(this))) {
      const velocity = isRunning ? this.runVelocity : this.walkVelocity;

      if (w) {
        targetVelocities.x -= velocity * Math.sin(yaw);
        targetVelocities.z -= velocity * Math.cos(yaw);
      }
      if (s) {
        targetVelocities.x += velocity * Math.sin(yaw);
        targetVelocities.z += velocity * Math.cos(yaw);
      }
      if (a) {
        targetVelocities.x -= velocity * Math.cos(yaw);
        targetVelocities.z += velocity * Math.sin(yaw);
      }
      if (d) {
        targetVelocities.x += velocity * Math.cos(yaw);
        targetVelocities.z -= velocity * Math.sin(yaw);
      }

      // Normalize diagonal movement
      const length = Math.sqrt(targetVelocities.x * targetVelocities.x + targetVelocities.z * targetVelocities.z);
      if (length > velocity) {
        const factor = velocity / length;
        targetVelocities.x *= factor;
        targetVelocities.z *= factor;
      }
    }

    // Jump
    if (sp && this.canJump(this)) {
      if (this.isGrounded && currentVelocity.y > -0.001 && currentVelocity.y <= 3) {
        targetVelocities.y = this.jumpVelocity;
      }
    }

    // Apply impulse relative to target velocities, with platform velocity
    const platformVelocity = this._platform ? this._platform.linearVelocity : { x: 0, y: 0, z: 0 };
    const deltaVelocities = {
      x: targetVelocities.x - currentVelocity.x + platformVelocity.x,
      y: targetVelocities.y + platformVelocity.y,
      z: targetVelocities.z - currentVelocity.z + platformVelocity.z,
    };

    const hasExternalVelocity =
      Math.abs(currentVelocity.x) > this.runVelocity ||
      Math.abs(currentVelocity.y) > this.jumpVelocity ||
      Math.abs(currentVelocity.z) > this.runVelocity;

    if (!hasExternalVelocity) {
      if (Object.values(deltaVelocities).some(v => v !== 0)) {
        const mass = entity.mass;
        entity.applyImpulse({
          x: deltaVelocities.x * mass,
          y: deltaVelocities.y * mass,
          z: deltaVelocities.z * mass,
        });
      }
    }

    // Rotation
    if (yaw !== undefined) {
      const halfYaw = yaw / 2;
      entity.setRotation({
        x: 0,
        y: Math.fround(Math.sin(halfYaw)),
        z: 0,
        w: Math.fround(Math.cos(halfYaw)),
      });
    }
  }
}
