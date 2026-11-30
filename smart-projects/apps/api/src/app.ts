import 'reflect-metadata';
import { INestApplication, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AiController } from './ai/ai.controller';
import { ReportsController } from './reports/reports.controller';
import { AuditController } from './audit/audit.controller';
import { AuthController } from './auth/auth.controller';
import { CatalogController } from './catalog/catalog.controller';
import { SamplesController } from './catalog/samples.controller';
import { ContactsController } from './contacts/contacts.controller';
import { MeasurementsController } from './measurements/measurements.controller';
import { QuotationsController } from './quotations/quotations.controller';
import { PurchaseOrdersController } from './inventory/purchase-orders.controller';
import { StockController } from './inventory/stock.controller';
import { WorkOrdersController } from './execution/work-orders.controller';
import { InstallationController } from './execution/installation.controller';
import { FinanceController } from './finance/finance.controller';
import { ServiceController } from './service/service.controller';
import { PortalController } from './service/portal.controller';
import { SupplierFinanceController } from './finance/supplier.controller';
import { ProjectsController } from './projects/projects.controller';
import { TasksController } from './tasks/tasks.controller';
import { SessionGuard } from './auth/session.guard';
import { ErrorFilter } from './common/http';
import { config } from './config';
import { DashboardController } from './dashboard/dashboard.controller';
import { Db } from './db/db.service';
import { OrgController } from './org/org.controller';
import { ProjectTypesController } from './project-types/project-types.controller';
import { RolesController } from './roles/roles.controller';
import { UsersController } from './users/users.controller';

@Module({
  imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: () => config.apiRateLimit }])],
  controllers: [AuthController, OrgController, UsersController, RolesController, AuditController, ProjectTypesController,
    DashboardController, ContactsController, ProjectsController, TasksController, MeasurementsController,
    CatalogController, SamplesController, QuotationsController, PurchaseOrdersController, StockController,
    WorkOrdersController, InstallationController, FinanceController, SupplierFinanceController,
    ServiceController, PortalController, AiController, ReportsController],
  providers: [
    Db,
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // runs first: rate limit before any DB work
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
})
export class AppModule {}

export function openApiDocument(app: INestApplication): OpenAPIObject {
  const doc = new DocumentBuilder()
    .setTitle('SMART PROJECTS API')
    .setDescription('Standalone project-management platform. Session cookie `sp_session`; state-changing requests '
      + 'must send header `X-SP-CSRF: 1`. All data is scoped to the tenant of the session.')
    .setVersion('0.12.0')
    .addCookieAuth('sp_session')
    .build();
  return SwaggerModule.createDocument(app, doc);
}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  if (process.env.SP_TRUST_PROXY) app.set('trust proxy', process.env.SP_TRUST_PROXY);
  app.use(helmet());
  app.use(cookieParser());
  // JSON up to 6 MB (supplier price lists, signatures); images are sent as raw bytes to the photo upload routes.
  app.useBodyParser('json', { limit: '6mb' });
  app.useBodyParser('raw', { type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], limit: '11mb' });
  app.disable('x-powered-by');
  SwaggerModule.setup('docs', app, () => openApiDocument(app));
  return app;
}
