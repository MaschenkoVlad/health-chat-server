import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test, type TestingModule } from '@nestjs/testing';
import { AccountError } from '../application/account.error';
import type { Principal } from '../application/auth.ports';
import { AuthService } from '../application/auth.service';
import { BearerGuard } from './bearer.guard';

const principal: Principal = {
  userId: 'synthetic-user',
  sessionId: 'synthetic-session',
};
const token = 'Synthetic.MixedCase_Token-42';

function httpContext(header: string | undefined) {
  const request: {
    get(name: string): string | undefined;
    principal?: Principal;
  } = { get: (name) => (name === 'authorization' ? header : undefined) };
  return { request, context: new ExecutionContextHost([request]) };
}

describe('BearerGuard', () => {
  let module: TestingModule;
  let guard: BearerGuard;
  const authenticate = jest.fn<
    ReturnType<AuthService['authenticate']>,
    Parameters<AuthService['authenticate']>
  >();

  beforeAll(async () => {
    module = await Test.createTestingModule({
      providers: [
        BearerGuard,
        { provide: AuthService, useValue: { authenticate } },
      ],
    }).compile();
    guard = module.get(BearerGuard);
  });
  beforeEach(() => {
    authenticate.mockReset().mockResolvedValue(principal);
  });
  afterAll(async () => {
    await module.close();
  });

  it.each(['Bearer', 'bearer', 'BEARER', 'bEaReR'])(
    'accepts the %s scheme and forwards the exact token',
    async (scheme) => {
      const { request, context } = httpContext(`${scheme} ${token}`);
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(authenticate).toHaveBeenCalledTimes(1);
      expect(authenticate).toHaveBeenCalledWith(token);
      expect(request.principal).toBe(principal);
    },
  );

  it.each([
    undefined,
    '',
    `Basic ${token}`,
    'Bearer',
    'bearer ',
    `Bearer${token}`,
    `Bearer\t${token}`,
    `bearer ${token} extra`,
    `bEaReR ${'x'.repeat(4090)}`,
  ])(
    'rejects invalid headers before authentication (case %#)',
    async (header) => {
      const { request, context } = httpContext(header);
      await expect(guard.canActivate(context)).rejects.toEqual(
        new AccountError('UNAUTHENTICATED'),
      );
      expect(authenticate).not.toHaveBeenCalled();
      expect(request.principal).toBeUndefined();
    },
  );

  it.each([
    new AccountError('UNAUTHENTICATED'),
    new Error('Synthetic storage failure'),
  ])(
    'propagates authentication failures without assigning identity (case %#)',
    async (error) => {
      authenticate.mockRejectedValue(error);
      const { request, context } = httpContext(`bearer ${token}`);
      await expect(guard.canActivate(context)).rejects.toBe(error);
      expect(authenticate).toHaveBeenCalledWith(token);
      expect(request.principal).toBeUndefined();
    },
  );
});
