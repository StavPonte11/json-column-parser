import { runGuard } from './runGuard';

runGuard(process.env, {
	log: (text: string) => console.log(text),
	fetch
}).then((code: number) => {
	process.exitCode = code;
});
