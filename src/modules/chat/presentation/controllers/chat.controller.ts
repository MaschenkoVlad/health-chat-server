import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { SendMessageUseCase } from '../../application/use-cases/send-message.use-case';
import { ListModelsUseCase } from '../../application/use-cases/list-models.use-case';
import type { ModelCatalog } from '../../application/ports/model-registry.port';
import { SendMessageDto } from '../dto/send-message.dto';
import { deliverChat } from '../streaming/deliver-chat';

/** Stateless guest routes; private persistence is composed in a separate controller/use case. */
@Controller('chat')
export class ChatController {
  constructor(
    private readonly sendMessage: SendMessageUseCase,
    private readonly listModels: ListModelsUseCase,
  ) {}
  @Get('models')
  models(): ModelCatalog {
    return this.listModels.execute();
  }
  @Post('message')
  @HttpCode(200)
  message(
    @Body() body: SendMessageDto,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    return deliverChat(request, response, async (streaming, signal) => {
      if (streaming)
        return this.sendMessage.executeStream(
          body.message,
          body.modelId,
          body.history,
          signal,
        );
      const reply = await this.sendMessage.execute(
        body.message,
        body.modelId,
        body.history,
        signal,
      );
      return {
        reply,
        chunks: [reply.answer],
        modelId: body.modelId ?? this.listModels.execute().defaultModelId,
      };
    });
  }
}
