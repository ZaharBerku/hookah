// app/api/novaposhta/route.js
import axios from "axios";
import { NextResponse, NextRequest } from "next/server";

import { env } from "@/utils/config";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const cityName = searchParams.get("cityName") || "";
    const findByString = searchParams.get("findByString") || "";
    const settlementRef = searchParams.get("settlementRef") || "";
    const typeOfWarehouseRef = searchParams.get("typeOfWarehouseRef") || "";
    const warehouseRef = searchParams.get("warehouseRef") || "";
    const page = searchParams.get("page") || "1";
    const language = searchParams.get("location") || "uk";
    const method = searchParams.get("method") || "searchSettlements";

    const response = await axios({
      method: "GET",
      url: env.NOVA_API,
      headers: {
        "Content-Type": "application/json"
      },
      data: {
        apiKey: env.NOVA_API_KEY,
        modelName: "Address",
        calledMethod: method,
        methodProperties: {
          FindByString: findByString,
          SettlementRef: settlementRef,
          TypeOfWarehouseRef: typeOfWarehouseRef,
          CityName: cityName,
          Limit: "15",
          Page: page,
          Language: language,
          ...(warehouseRef && { Ref: warehouseRef })
        }
      }
    });

    return NextResponse.json(response.data);
  } catch (error) {
    let errorMessage = "An unknown error occurred";

    if (error instanceof Error) {
      errorMessage = error.message;
    } else if (typeof error === "string") {
      errorMessage = error;
    }

    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
