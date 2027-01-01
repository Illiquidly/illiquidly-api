import { CrudConfigService } from "@rewiko/crud";

// The @Crud decorators read this when their file is loaded, so this one has to come first.
// Our entities have no serialization rules: without this, every response is copied for nothing.
CrudConfigService.load({ serialize: { get: false, getMany: false } });
