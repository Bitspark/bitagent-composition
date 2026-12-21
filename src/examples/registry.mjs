import { BundleRegistry } from '../providers/bundle-registry.mjs';
import { registerBasicComposers } from '../codecs/basic-materializers.mjs';
import { registerBundleAssembly } from '../codecs/assembly.mjs';
import { registerRepositoryComposer } from '../codecs/repository-materializer.mjs';

export function createExampleRegistry(options = undefined) {
  const registry = new BundleRegistry(options);
  registerBasicComposers(registry);
  registerBundleAssembly(registry);
  registerRepositoryComposer(registry);
  return registry;
}
