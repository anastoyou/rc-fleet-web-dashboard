export type VehicleType = "CAR_6X6_AI" | "CAR_SMALL_C3" | "EXCAVATOR_8M";

export type AutonomousMode =
  | "MANUAL"
  | "ROAM_NO_HIT"
  | "PERSON_FOLLOW"
  | "LINE_FOLLOW_IR"
  | "LINE_FOLLOW_CAM"
  | "PET_INTERACTIVE";

export type TerrainMode = "CRAWL" | "BALANCED" | "TRACK";

export type BatteryState = "NORMAL" | "LOW" | "CRITICAL" | "CHARGING" | "FULL";

export interface FleetVehicleSpec {
  deviceId: string;
  displayName: string;
  type: VehicleType;
  hasMountedPhone: boolean;
  hasTft: boolean;
  maxSteerPwmPct: number;
}

export const FLEET_VEHICLES: FleetVehicleSpec[] = [
  { deviceId: "CAR_001", displayName: "6x6 AI Crawler", type: "CAR_6X6_AI", hasMountedPhone: true, hasTft: true, maxSteerPwmPct: 42 },
  { deviceId: "EXCAVATOR_001", displayName: "8-Motor Excavator", type: "EXCAVATOR_8M", hasMountedPhone: false, hasTft: false, maxSteerPwmPct: 100 },
  { deviceId: "CAR_002", displayName: "Small Car #2 (C3)", type: "CAR_SMALL_C3", hasMountedPhone: false, hasTft: false, maxSteerPwmPct: 100 },
  { deviceId: "CAR_003", displayName: "Small Car #3 (C3)", type: "CAR_SMALL_C3", hasMountedPhone: false, hasTft: false, maxSteerPwmPct: 100 },
  { deviceId: "CAR_004", displayName: "Small Car #4 (C3)", type: "CAR_SMALL_C3", hasMountedPhone: false, hasTft: false, maxSteerPwmPct: 100 },
];

export interface VehicleTelemetry {
  timestampMs: number;
  deviceId: string;
  type: VehicleType;
  connectionTier: string;
  espLinkActive: boolean;
  espTransport: string;
  ipAddress: string;
  wifiSsid: string;
  rssiDbm: number;
  battV: number;
  battPct: number;
  battState: BatteryState;
  isExternalChargerPlugged: boolean;
  phoneChargeRelayOn: boolean;
  tofMm: number[];
  irCliffFlags: boolean[];
  motorPwmPct: number[];
  steerApplied: number;
  throttleApplied: number;
  terrain: TerrainMode;
  activeMode: AutonomousMode;
  tftDetailsView: boolean;
  faceMood: string;
  hapticEvent: string;
  mountedPhoneOnline: boolean;
  phoneBattPct: number;
  phoneCharging: boolean;
  phoneTempC: number;
  rootGranted: boolean;
  cameraStreaming: boolean;
  torchOn: boolean;
  dvrRecording: boolean;
  dvrFreeGb: number;
  gpsLat: number;
  gpsLon: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aiTargetDetected: boolean;
  aiTargetOffsetX: number;
  aiTargetConfidence: number;
  lastPetCommand: string;
  mcpServerPort: number;
  cloudConnected: boolean;
}

export interface DriveCommand {
  seq?: number;
  deviceId: string;
  token?: string;
  steer?: number;
  throttle?: number;
  arm?: [number, number, number];
  tool?: [number, number];
  baseRotate?: number;
  leftTrack?: number;
  rightTrack?: number;
  terrain?: TerrainMode;
  mode?: AutonomousMode;
  eStop?: boolean;
  durationMs?: number;
}

export function defaultTelemetry(spec: FleetVehicleSpec): VehicleTelemetry {
  return {
    timestampMs: 0,
    deviceId: spec.deviceId,
    type: spec.type,
    connectionTier: "OFFLINE",
    espLinkActive: false,
    espTransport: "WIFI_FALLBACK",
    ipAddress: "127.0.0.1",
    wifiSsid: "Standby",
    rssiDbm: -60,
    battV: spec.type === "CAR_6X6_AI" ? 11.85 : 3.85,
    battPct: 78,
    battState: "NORMAL",
    isExternalChargerPlugged: false,
    phoneChargeRelayOn: false,
    tofMm: [850, 920, 640, 660, 48],
    irCliffFlags: [false, false, false, false],
    motorPwmPct: [0, 0, 0, 0],
    steerApplied: 0,
    throttleApplied: 0,
    terrain: "BALANCED",
    activeMode: "MANUAL",
    tftDetailsView: false,
    faceMood: "IDLE",
    hapticEvent: "NONE",
    mountedPhoneOnline: false,
    phoneBattPct: 0,
    phoneCharging: false,
    phoneTempC: 0,
    rootGranted: false,
    cameraStreaming: false,
    torchOn: false,
    dvrRecording: false,
    dvrFreeGb: 48.0,
    gpsLat: 0,
    gpsLon: 0,
    headingDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    aiTargetDetected: false,
    aiTargetOffsetX: 0,
    aiTargetConfidence: 0,
    lastPetCommand: "Ready",
    mcpServerPort: 8765,
    cloudConnected: false,
  };
}
