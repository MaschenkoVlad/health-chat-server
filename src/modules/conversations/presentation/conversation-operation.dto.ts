import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { Equals, IsUUID } from 'class-validator';
import { ConversationTitle, ExpectedRevision } from './conversation.dto';

/** Normalize UUID spelling before computing or comparing a receipt fingerprint. */
function CanonicalUuid() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.toLowerCase() : value,
    ),
    IsUUID(),
  );
}

abstract class OperationDto {
  @CanonicalUuid()
  operationId!: string;
}

abstract class TargetOperationDto extends OperationDto {
  @CanonicalUuid()
  conversationId!: string;

  @ExpectedRevision()
  expectedRevision!: number;
}

/** Replayable creates require an explicit title and receive a server-generated ID. */
export class CreateConversationOperationDto extends OperationDto {
  @Equals('create')
  kind!: 'create';

  @ConversationTitle()
  title!: string;
}

/** Rename only the revision the client saw. */
export class RenameConversationOperationDto extends TargetOperationDto {
  @Equals('rename')
  kind!: 'rename';

  @ConversationTitle()
  title!: string;
}

/** Deletion requires a target and revision and accepts no title. */
export class DeleteConversationOperationDto extends TargetOperationDto {
  @Equals('delete')
  kind!: 'delete';
}
