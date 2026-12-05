export type WorkspaceTab =
  | 'console'
  | 'router'
  | 'integrations'
  | 'memory'
  | 'architecture';

export type ProviderStatus = 'ready' | 'rate_limited' | 'degraded' | 'disabled';

export type TaskProfile = 'fast_dialogue' | 'search_tools' | 'deep_coding';
export type RoutingMode = 'auto' | TaskProfile;
export type NeuralVoiceName = 'Charon' | 'Kore' | 'Fenrir' | 'Puck' | 'Zephyr';

export interface LlmProviderState {
  id: string;
  name: string;
  model: string;
  tier: string;
  priority: number;
  rpmLimit: number;
  rpmUsed: number;
  rpdLimit: number;
  rpdUsed: number;
  avgLatencyMs: number;
  status: ProviderStatus;
  cooldownUntil: number | null;
  supportsTools: boolean;
  supportsSearch: boolean;
  bestFor: TaskProfile[];
  endpointLabel: string;
}

export interface ToolExecutionRecord {
  id: string;
  toolName: string;
  source: 'gemini_search' | 'home_assistant' | 'alexa' | 'mcp' | 'mqtt' | 'memory' | 'plugin' | 'workspace';
  summary: string;
  args: Record<string, unknown>;
  result: string;
  status: 'ok' | 'pending_approval' | 'error';
  timestamp: string;
}

export interface SearchSource {
  title: string;
  uri: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  modelUsed?: string;
  providerName?: string;
  taskProfile?: TaskProfile;
  thinkingTier?: string;
  latencyMs?: number;
  toolCalls?: ToolExecutionRecord[];
  sources?: SearchSource[];
  error?: boolean;
}

export interface HomeAssistantEntity {
  entityId: string;
  friendlyName: string;
  domain: 'light' | 'climate' | 'sensor' | 'switch' | 'script';
  area: string;
  state: string;
  attributes: {
    brightnessPct?: number;
    temperature?: number;
    targetTemperature?: number;
    unit?: string;
    humidity?: number;
    powerWatts?: number;
  };
  lastUpdated: string;
}

export interface EchoDevice {
  entityId: string;
  name: string;
  room: string;
  status: 'online' | 'standby';
  volumePct: number;
  lastAnnouncement?: string;
}

export interface AlexaEventLog {
  id: string;
  direction: 'outbound_tts' | 'inbound_skill';
  device: string;
  text: string;
  response?: string;
  timestamp: string;
}

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'sse';
  target: string;
  status: 'connected' | 'disconnected';
  tools: McpToolSpec[];
  lastPingMs: number;
}

export interface MqttMessage {
  id: string;
  topic: string;
  payload: string;
  qos: 0 | 1;
  direction: 'pub' | 'sub';
  node: string;
  timestamp: string;
}

export interface MemoryItem {
  id: string;
  category: 'preference' | 'fact' | 'routine' | 'conversation';
  content: string;
  tags: string[];
  source: 'voice' | 'manual' | 'jarvis_memoria_md' | 'auto_extract';
  createdAt: string;
  similarityScore?: number;
}

export interface PluginValidationResult {
  valid: boolean;
  toolName: string | null;
  description: string | null;
  errors: string[];
  warnings: string[];
  riskLevel: 'low' | 'medium' | 'high';
}

export interface DynamicPlugin {
  id: string;
  filename: string;
  toolName: string;
  description: string;
  code: string;
  status: 'pending_approval' | 'active' | 'rejected';
  validation: PluginValidationResult;
  createdAt: string;
  approvedAt?: string;
  author: 'jarvis_self_evolve' | 'user';
}

export interface WorkspaceFile {
  name: string;
  language: string;
  content: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface HostTelemetry {
  hostname: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  loadAvg1m: number;
  memUsedMb: number;
  memTotalMb: number;
  memUsedPct: number;
  uptimeSec: number;
  cpuTempC: number | null;
  source: 'live_os';
  sampledAt: string;
}

export interface HomeAssistantConnection {
  configured: boolean;
  connected: boolean;
  url: string | null;
  lastSyncAt: string | null;
  error: string | null;
}

export interface JarvisSystemState {
  authRequired: boolean;
  activeProviderId: string;
  providers: LlmProviderState[];
  haConnection: HomeAssistantConnection;
  hostTelemetry: HostTelemetry;
  haEntities: HomeAssistantEntity[];
  echoDevices: EchoDevice[];
  alexaLogs: AlexaEventLog[];
  mcpServers: McpServerConfig[];
  mqttMessages: MqttMessage[];
  memories: MemoryItem[];
  plugins: DynamicPlugin[];
  workspaceFiles: WorkspaceFile[];
  hotReloadCount: number;
  proxmoxHost: string;
}

export interface BlueprintFile {
  path: string;
  category: 'infrastructure' | 'backend' | 'alexa_docs';
  language: string;
  summary: string;
  content: string;
}
