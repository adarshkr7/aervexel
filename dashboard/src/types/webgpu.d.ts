// Minimal ambient WebGPU types so strict tsc compiles without requiring @webgpu/types npm install.
export {};

declare global {
  interface GPUCanvasContext {
    configure(config: {
      device: GPUDevice;
      format: string;
      alphaMode?: 'opaque' | 'premultiplied';
    }): void;
    getCurrentTexture(): GPUTexture;
  }

  interface GPUAdapterLimits {
    readonly maxStorageBufferBindingSize?: number;
    readonly maxBufferSize?: number;
    readonly maxComputeWorkgroupSizeX?: number;
    readonly maxComputeWorkgroupSizeY?: number;
    readonly maxComputeWorkgroupSizeZ?: number;
    readonly maxComputeInvocationsPerWorkgroup?: number;
    readonly maxStorageBuffersPerShaderStage?: number;
    readonly maxComputeWorkgroupsPerDimension?: number;
  }

  interface GPUAdapter {
    readonly info?: {
      readonly device?: string;
      readonly description?: string;
      readonly vendor?: string;
      readonly architecture?: string;
    };
    readonly features?: {
      has(feature: string): boolean;
    };
    readonly limits?: GPUAdapterLimits;
    requestDevice(descriptor?: {
      requiredFeatures?: readonly string[];
      requiredLimits?: Record<string, number>;
    }): Promise<GPUDevice>;
  }

  interface GPUDevice {
    readonly queue: GPUQueue;
    readonly features?: {
      has(feature: string): boolean;
    };
    readonly limits?: GPUAdapterLimits;
    readonly lost?: Promise<{ readonly reason: string; readonly message: string }>;
    addEventListener?(type: string, listener: (ev: { readonly error?: { readonly message?: string } }) => void): void;
    removeEventListener?(type: string, listener: (ev: { readonly error?: { readonly message?: string } }) => void): void;
    createShaderModule(descriptor: { code: string; label?: string }): GPUShaderModule;
    createBuffer(descriptor: {
      size: number;
      usage: number;
      mappedAtCreation?: boolean;
      label?: string;
    }): GPUBuffer;
    createTexture(descriptor: {
      size: [number, number] | { width: number; height: number };
      format: string;
      usage: number;
    }): GPUTexture;
    createSampler(descriptor?: {
      magFilter?: 'nearest' | 'linear';
      minFilter?: 'nearest' | 'linear';
      addressModeU?: 'clamp-to-edge';
      addressModeV?: 'clamp-to-edge';
    }): GPUSampler;
    createBindGroupLayout(descriptor: unknown): GPUBindGroupLayout;
    createPipelineLayout(descriptor: unknown): GPUPipelineLayout;
    createComputePipeline(descriptor: unknown): GPUComputePipeline;
    createRenderPipeline(descriptor: unknown): GPURenderPipeline;
    createBindGroup(descriptor: unknown): GPUBindGroup;
    createCommandEncoder(descriptor?: unknown): GPUCommandEncoder;
    destroy(): void;
  }

  interface GPUQueue {
    writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView): void;
    submit(commandBuffers: readonly GPUCommandBuffer[]): void;
  }

  interface GPUBuffer {
    readonly mapState: 'unmapped' | 'pending' | 'mapped';
    mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
    getMappedRange(offset?: number, size?: number): ArrayBuffer;
    unmap(): void;
    destroy(): void;
  }

  interface GPUTexture {
    createView(): GPUTextureView;
    destroy(): void;
  }

  interface GPUTextureView {}
  interface GPUSampler {}
  interface GPUShaderModule {}
  interface GPUBindGroupLayout {}
  interface GPUPipelineLayout {}
  interface GPUComputePipeline {
    getBindGroupLayout(index: number): GPUBindGroupLayout;
  }
  interface GPURenderPipeline {
    getBindGroupLayout(index: number): GPUBindGroupLayout;
  }
  interface GPUBindGroup {}
  interface GPUCommandBuffer {}

  interface GPUCommandEncoder {
    beginComputePass(): GPUComputePassEncoder;
    beginRenderPass(descriptor: unknown): GPURenderPassEncoder;
    copyBufferToBuffer(
      src: GPUBuffer,
      srcOffset: number,
      dst: GPUBuffer,
      dstOffset: number,
      size: number,
    ): void;
    finish(): GPUCommandBuffer;
  }

  interface GPUComputePassEncoder {
    setPipeline(pipeline: GPUComputePipeline): void;
    setBindGroup(index: number, bindGroup: GPUBindGroup, dynamicOffsets?: readonly number[]): void;
    dispatchWorkgroups(x: number, y?: number, z?: number): void;
    end(): void;
  }

  interface GPURenderPassEncoder {
    setPipeline(pipeline: GPURenderPipeline): void;
    setBindGroup(index: number, bindGroup: GPUBindGroup): void;
    draw(vertexCount: number, instanceCount?: number): void;
    end(): void;
  }

  interface GPU {
    requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GPUAdapter | null>;
    getPreferredCanvasFormat(): string;
  }

  interface Navigator {
    readonly gpu?: GPU;
  }

  const GPUBufferUsage: {
    readonly MAP_READ: number;
    readonly COPY_SRC: number;
    readonly COPY_DST: number;
    readonly UNIFORM: number;
    readonly STORAGE: number;
  };

  const GPUMapMode: {
    readonly READ: number;
  };

  const GPUTextureUsage: {
    readonly TEXTURE_BINDING: number;
    readonly RENDER_ATTACHMENT: number;
  };

  const GPUShaderStage: {
    readonly COMPUTE: number;
    readonly VERTEX: number;
    readonly FRAGMENT: number;
  };
}
