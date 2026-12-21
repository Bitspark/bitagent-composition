import { fileURLToPath } from 'node:url';

const contractFixtureUrl = (directory, name) =>
  import.meta.resolve(`@bitspark/bitagent-composition-interface/fixtures/${directory}/${name}`);

export const contractFixturePath = (name) =>
  fileURLToPath(contractFixtureUrl('valid', name));
