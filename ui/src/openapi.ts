import { OpenApi } from "effect/http-api"
import { BotelHttpApi } from "./api.ts"

// `mise run build:assets` writes this to the file that the server answers `/openapi.json` with.
console.log(JSON.stringify(OpenApi.fromApi(BotelHttpApi)))
