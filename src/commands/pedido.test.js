import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationCommandOptionType, ApplicationCommandType } from 'discord.js';
import { pedido } from './pedido.js';

test('comando se chama pedido', () => {
  assert.equal(pedido.name, 'pedido');
});

test('comando tem descrição em português', () => {
  assert.equal(typeof pedido.description, 'string');
  assert.ok(pedido.description.length > 0);
});

test('opção tópico é obrigatória e do tipo STRING', () => {
  assert.equal(pedido.options.length, 1);

  const json = pedido.toJSON();
  const options = json.options ?? [];
  assert.equal(options.length, 1);

  const topico = options[0];
  assert.ok(topico);
  assert.equal(topico.name, 'tópico');
  assert.equal(topico.type, ApplicationCommandOptionType.String);
  assert.equal(topico.required, true);
});

test('toJSON serializa o comando corretamente', () => {
  const json = pedido.toJSON();

  assert.equal(json.name, 'pedido');
  assert.equal(json.type, ApplicationCommandType.ChatInput);
  assert.ok(json.description.length > 0);
});

test('toJSON serializa a opção tópico corretamente', () => {
  const json = pedido.toJSON();
  const options = json.options ?? [];

  assert.equal(options.length, 1);

  const topico = options[0];
  assert.ok(topico);
  assert.equal(topico.name, 'tópico');
  assert.equal(topico.type, ApplicationCommandOptionType.String);
  assert.equal(topico.description.length > 0, true);
  assert.equal(topico.required, true);
});

test('definição é compatível com registro REST (JSON serializável e sem extras)', () => {
  const json = pedido.toJSON();

  // Estrutura mínima esperada pelo endpoint de application commands.
  assert.equal(typeof json.name, 'string');
  assert.equal(typeof json.description, 'string');
  assert.equal(json.type, ApplicationCommandType.ChatInput);
  assert.ok(Array.isArray(json.options));

  // `undefined` é removido pelo JSON; chaves `undefined` não são enviadas ao REST.
  const serialized = JSON.stringify(json);
  assert.ok(!serialized.includes('undefined'));
  // Round-trip por string garante que não há valores não serializáveis.
  assert.equal(serialized, JSON.stringify(JSON.parse(serialized)));

  // Não implementa execução nesta etapa.
  assert.equal('execute' in pedido, false);
});
