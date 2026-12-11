import type {
  ModelCatalog,
  ModelRegistryPort,
} from '../ports/model-registry.port';

/** Reads the same configured catalog used for generation, without provider I/O. */
export class ListModelsUseCase {
  constructor(private readonly models: ModelRegistryPort) {}

  execute(): ModelCatalog {
    return this.models.catalog();
  }
}
