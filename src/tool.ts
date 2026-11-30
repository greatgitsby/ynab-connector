import { z } from "zod";
import type {
  CallToolResult,
  McpServer,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { handleError, scopeDeniedError } from "./format";
import type { YnabClient } from "./ynab";
import type { Props } from "./ynab-auth";

type InputShape = z.ZodRawShape;
type OutputObject = z.ZodObject<z.ZodRawShape>;
type Handler<I extends InputShape> = (
  args: z.infer<z.ZodObject<I>>,
  client: YnabClient,
) => Promise<CallToolResult> | CallToolResult;

const READ_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

export const createToolRegistrar = (
  server: McpServer,
  client: YnabClient,
  props: Props,
) => ({
  read<I extends InputShape, O extends OutputObject>(
    name: string,
    config: {
      title: string;
      description: string;
      inputSchema: I;
      outputSchema: O;
    },
    handler: Handler<I>,
  ) {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        annotations: READ_ANNOTATIONS,
        inputSchema: z.object(config.inputSchema),
        outputSchema: config.outputSchema,
      },
      async (args) => {
        try {
          return await handler(args, client);
        } catch (e) {
          return handleError(e);
        }
      },
    );
  },

  write<I extends InputShape, O extends OutputObject>(
    name: string,
    config: {
      title: string;
      description: string;
      inputSchema: I;
      outputSchema?: O;
      annotations?: Partial<ToolAnnotations>;
    },
    handler: Handler<I>,
  ) {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        annotations: { ...WRITE_ANNOTATIONS, ...config.annotations },
        inputSchema: z.object(config.inputSchema),
        ...(config.outputSchema ? { outputSchema: config.outputSchema } : {}),
      },
      async (args) => {
        if (!props.canWrite) return scopeDeniedError();
        try {
          return await handler(args, client);
        } catch (e) {
          return handleError(e);
        }
      },
    );
  },
});

export type ToolRegistrar = ReturnType<typeof createToolRegistrar>;
