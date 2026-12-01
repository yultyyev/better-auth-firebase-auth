import { Module } from "@nestjs/common";
import { AuthModule } from "@thallesp/nestjs-better-auth";
import { auth } from "./auth.js";
import { MeController } from "./me.controller.js";

@Module({
	imports: [AuthModule.forRoot({ auth })],
	controllers: [MeController],
})
export class AppModule {}
