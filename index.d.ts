/// <reference lib="dom" />
import { KeyObject } from 'node:crypto'
import EventEmitter from 'node:events'
import { RemoteInfo, Socket } from 'node:dgram'
import { Server as HttpServer } from 'node:http'

declare module 'nethernet' {

  // Both backends expose the WebRTC interfaces used by NetherNet.
  export interface RTCPeerConnectionLike extends RTCPeerConnection {}

  export interface RTCDataChannelLike extends RTCDataChannel {}

  export interface IceServer {
    urls: string | string[]
    username?: string
    credential?: string
  }

  export interface ResponsePacket {
    binary: number[]
    buffer: Buffer
    writeIndex: number
    readIndex: number
    id: number
    packetLength: number
    senderId: bigint
    data: Buffer
  }

  export class Connection {
    nethernet: Client | Server;
    address: bigint;
    rtcConnection: RTCPeerConnectionLike;
    reliable: RTCDataChannelLike | null;
    unreliable: RTCDataChannelLike | null;
    promisedSegments: number;
    buf: Buffer | null;
    sendQueue: Buffer[];

    closed: boolean;

    constructor(nethernet: Client | Server, address: bigint, rtcConnection: RTCPeerConnectionLike);
    setChannels(reliable?: RTCDataChannelLike | null, unreliable?: RTCDataChannelLike | null): void;
    handleMessage(data: Buffer | string | ArrayBuffer): void;
    send(data: Buffer | string): number;
    sendNow(data: Buffer): number;
    flushQueue(): void;
    close(reason?: string): void;
  }

  export type WebRTCBackend = 'werift' | 'wrtc' | 'auto'

  export interface HttpServerOptions {
    /** TCP port; Minecraft uses the port of the address the player enters. */
    port: number;
    /** Address to listen on (default: all). */
    host?: string;
    /** EC P-384 key that clients remember the server by (default: a new one for every Server). */
    privateKey?: KeyObject | string | Buffer;
    /** Shown to players as untrusted text when they are asked to approve the key. */
    domain?: string;
  }

  export interface ServerOptions {
    /** Answer HTTP signalling, for joins by address, instead of LAN discovery. */
    http?: HttpServerOptions;
    /** Default: werift. auto prefers the optional native backend when loadable. */
    webrtcBackend?: WebRTCBackend;
    /** Local IPv4 address for UDP discovery (default: 0.0.0.0). Does not restrict ICE candidates. */
    host?: string;
    networkId?: bigint;
    credentials?: (string | IceServer)[];
    iceServers?: (string | IceServer)[];
    acceptTimeoutMs?: number;
  }

  export interface ServerEvents {
    openConnection: (connection: Connection) => void;
    closeConnection: (connectionId: bigint, reason: string) => void;
    encapsulated: (data: Buffer, connectionId: bigint) => void;
    close: (reason?: string) => void;
  }

  export class Server extends EventEmitter {
    options: ServerOptions;
    credentials: IceServer[];
    acceptTimeoutMs: number;
    networkId: bigint;
    connections: Map<bigint, Connection>;
    acceptTimeouts: Map<bigint, NodeJS.Timeout>;
    /** A Buffer for LAN discovery, an object for HTTP. */
    advertisement?: Buffer | Omit<HttpAdvertisement, 'raw'>;
    socket: Socket;
    httpServer?: HttpServer;
    serializer: any;
    deserializer: any;

    constructor(options?: ServerOptions);
    handleCandidate(signal: SignalStructure, respond?: (signal: SignalStructure) => void): Promise<void>;
    handleOffer(signal: SignalStructure, respond: (signal: SignalStructure) => void, credentials?: (string | IceServer)[], identity?: Identity): Promise<void>;
    processPacket(buffer: Buffer, rinfo: RemoteInfo): void;
    setAdvertisement(advertisement: Buffer | Omit<HttpAdvertisement, 'raw'>): void;
    handleRequest(rinfo: RemoteInfo): void;
    handleMessage(packet: any, rinfo: RemoteInfo): void;
    listen(): Promise<void>;
    close(reason?: string): void;

    on<K extends keyof ServerEvents>(event: K, listener: ServerEvents[K]): this;
    emit<K extends keyof ServerEvents>(event: K, ...args: Parameters<ServerEvents[K]>): boolean;
  }

  export interface ClientEvents {
    connected: (connection: Connection) => void;
    disconnect: (connectionId: bigint, reason: string) => void;
    encapsulated: (data: Buffer, connectionId: bigint) => void;
    pong: (packet: any) => void;
    error: (error: Error) => void;
  }

  export interface Identity {
    privateKey: KeyObject | string | Buffer;
    token: string;
    domain?: string;
  }

  export interface HttpOptions {
    /** HTTP(S) origin, without a path, query, or credentials. */
    url: string;
    /** sha256:<lowercase hex> of the operator public key's DER SPKI. */
    serverKey?: string;
    /** Explicit approval for an unknown plain-HTTP key, after signature verification. */
    onServerKey?: (fingerprint: string, origin: string) => boolean | Promise<boolean>;
  }

  export interface HttpAdvertisement {
    name?: string;
    protocol?: number;
    version?: string;
    level?: string;
    players?: number;
    maxPlayers?: number;
    gameType?: number;
    raw: string;
  }

  export function pingHttp(origin: string, options?: { timeout?: number, signal?: AbortSignal }): Promise<HttpAdvertisement>;

  export interface ClientOptions {
    /** Direct HTTP signalling instead of LAN discovery. Requires identity; use 0n as the remote ID. */
    http?: HttpOptions;
    /** Default: werift. auto prefers the optional native backend when loadable. */
    webrtcBackend?: WebRTCBackend;
    identity?: Identity;
    networkId?: bigint;
    connectionId?: bigint;
    credentials?: (string | IceServer)[];
    iceServers?: (string | IceServer)[];
    /** Offer/answer deadline, including HTTP ICE gathering and key approval (default: 15000). */
    responseTimeoutMs?: number;
    inactivityTimeoutMs?: number;
  }

  export class Client extends EventEmitter {
    identity?: Identity;
    serverNetworkId: bigint;
    broadcastAddress: string;
    networkId: bigint;
    connectionId: bigint;
    socket: Socket;
    serializer: any;
    deserializer: any;
    responses: Map<bigint, any>;
    addresses: Map<bigint, RemoteInfo>;
    credentials: IceServer[];
    responseTimeoutMs: number;
    inactivityTimeoutMs: number;
    signalHandler: (signal: SignalStructure) => void;
    connection?: Connection | null;
    rtcConnection?: RTCPeerConnectionLike | null;
    pingInterval?: NodeJS.Timeout;
    running: boolean;

    constructor(networkId: bigint, broadcastAddress?: string);
    constructor(networkId: bigint, broadcastAddress: string | undefined, options: ClientOptions);
    handleCandidate(signal: SignalStructure): Promise<void>;
    handleAnswer(signal: SignalStructure): Promise<void>;
    createOffer(): Promise<void>;
    processPacket(buffer: Buffer, rinfo: RemoteInfo): void;
    handleResponse(packet: any, rinfo: RemoteInfo): void;
    handleMessage(packet: any): void;
    handleSignal(signal: SignalStructure): void;
    sendDiscoveryRequest(): void;
    sendDiscoveryMessage(signal: SignalStructure): void;
    connect(): void;
    send(buffer: Buffer): void;
    ping(): void;
    close(reason?: string): void;

    on<K extends keyof ClientEvents>(event: K, listener: ClientEvents[K]): this;
    emit<K extends keyof ClientEvents>(event: K, ...args: Parameters<ClientEvents[K]>): boolean;
  }

  export enum SignalType {
    ConnectRequest = 'CONNECTREQUEST',
    ConnectResponse = 'CONNECTRESPONSE',
    CandidateAdd = 'CANDIDATEADD',
    ConnectError = 'CONNECTERROR'
  }

  export enum ErrorCode {
    None = 0,
    DestinationNotLoggedIn = 1,
    NegotiationTimeout = 2,
    WrongTransportVersion = 3,
    FailedToCreatePeerConnection = 4,
    ICE = 5,
    ConnectRequest = 6,
    ConnectResponse = 7,
    CandidateAdd = 8,
    InactivityTimeout = 9,
    FailedToCreateOffer = 10,
    FailedToCreateAnswer = 11,
    FailedToSetLocalDescription = 12,
    FailedToSetRemoteDescription = 13,
    NegotiationTimeoutWaitingForResponse = 14,
    NegotiationTimeoutWaitingForAccept = 15,
    IncomingConnectionIgnored = 16,
    SignalingParsingFailure = 17,
    SignalingUnknownError = 18,
    SignalingUnicastMessageDeliveryFailed = 19,
    SignalingBroadcastDeliveryFailed = 20,
    SignalingMessageDeliveryFailed = 21,
    SignalingTurnAuthFailed = 22,
    SignalingFallbackToBestEffortDelivery = 23,
    NoSignalingChannel = 24,
    NotLoggedIn = 25,
    SignalingFailedToSend = 26
  }

  export class SignalStructure {
    type: SignalType;
    connectionId: bigint;
    data: string;
    networkId?: bigint;

    constructor(type: SignalType, connectionId: bigint, data: string, networkId?: bigint);
    toString(): string;
    static fromString(message: string): SignalStructure;
  }

}
