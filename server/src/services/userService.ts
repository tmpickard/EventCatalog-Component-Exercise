import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { MemoryUserRepository } from '../repositories/MemoryUserRepository.js';
import type { UserRepository } from '../repositories/UserRepository.js';
import { DuplicateEmailError } from '../repositories/UserRepository.js';
import type { UserRecord, NewUser } from '../types/user.js';

const passwordHashOptions = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export { DuplicateEmailError };

export interface UserService {
  createUser(input: NewUser): Promise<UserRecord>;
  authenticate(email: string, password: string): Promise<UserRecord | undefined>;
  getById(id: string): Promise<UserRecord | undefined>;
  getByEmail(email: string): Promise<UserRecord | undefined>;
}

export function createUserService(
  now: () => Date = () => new Date(),
  repository: UserRepository = new MemoryUserRepository(),
): UserService {
  return {
    async createUser(input) {
      const email = input.email.trim().toLowerCase();
      const passwordHash = await argon2.hash(input.password, passwordHashOptions);
      return repository.create({
        id: randomUUID(),
        email,
        displayName: input.displayName.trim(),
        passwordHash,
        createdAt: now().toISOString(),
      });
    },

    async authenticate(email, password) {
      const user = await repository.findByEmail(email.trim().toLowerCase());
      if (user === undefined) {
        await argon2.hash(password, passwordHashOptions);
        return undefined;
      }
      return (await argon2.verify(user.passwordHash, password)) ? user : undefined;
    },

    getById(id) {
      return repository.findById(id);
    },

    getByEmail(email) {
      return repository.findByEmail(email.trim().toLowerCase());
    },
  };
}
